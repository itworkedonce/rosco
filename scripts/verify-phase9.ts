import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import WebSocket from 'ws'
import { Window } from 'happy-dom'
import { initializeStarterWorkspace, stampElementRoscoId } from '../packages/design-engine/src/index.ts'
import {
  STARTER_PLUGIN_CONTRACT_DTS,
  STARTER_PLUGIN_FILES,
  STARTER_PLUGINS_CONFIG_JSON,
} from '../packages/design-engine/src/starterPlugins.ts'
import { isElementId } from '../shared/elementId.ts'
import { sanitizeInlineSvg, sanitizeStageOverlaySvg } from '../src/lib/sanitizeSvg.ts'

const REPO_ROOT = path.resolve(import.meta.dir, '..')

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
      /* starting */
    }
    await new Promise((r) => setTimeout(r, 80))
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
      ws.send(JSON.stringify({ type: 'join', canvasId: 'default', clientId: 'p9-verifier', name: 'P9', kind: 'user' }))
      resolve()
    })
    ws.once('error', reject)
  })
  return {
    events,
    async waitFor(predicate, timeoutMs = 5000) {
      const deadline = Date.now() + timeoutMs
      while (Date.now() < deadline) {
        if (events.some(predicate)) return
        await new Promise<void>((resolve) => {
          const timer = setTimeout(() => resolve(), 30)
          waiters.push(() => {
            clearTimeout(timer)
            resolve()
          })
        })
      }
      throw new Error(`Timed out waiting for WS event; received: ${JSON.stringify(events.map((e) => e.type))}`)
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
}): Promise<{ proc: ChildProcess; baseUrl: string; wsUrl: string }> {
  const proc = spawn(process.execPath, ['server/index.ts'], {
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
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const baseUrl = `http://127.0.0.1:${params.port}`
  const wsUrl = `ws://127.0.0.1:${params.port}/ws`
  await waitForHealth(baseUrl)
  return { proc, baseUrl, wsUrl }
}

async function stopServer(proc: ChildProcess | null): Promise<void> {
  if (!proc) return
  try {
    proc.kill('SIGTERM')
    await Promise.race([
      new Promise<void>((resolve) => proc.once('exit', () => resolve())),
      new Promise<void>((resolve) => setTimeout(resolve, 1500)),
    ])
  } catch {
    /* ignore */
  }
}

function verifyStaticPhase9(): void {
  // 1. Audit report
  const reportPath = path.join(REPO_ROOT, 'docs', 'phase-9-audit-report.md')
  assert.ok(existsSync(reportPath), 'Expected docs/phase-9-audit-report.md')
  const report = readFileSync(reportPath, 'utf8')
  for (const heading of ['Bucket A', 'Bucket B', 'Bucket C', 'Bucket D', 'Bundle']) {
    assert.ok(report.includes(heading), `Audit report missing section ${heading}`)
  }

  // 2. Contract parity + line budget + registerTool types
  const rootContract = readFileSync(path.join(REPO_ROOT, '.canvas', 'plugin-contract.d.ts'), 'utf8')
  const pkgContract = readFileSync(path.join(REPO_ROOT, 'packages', 'plugin-contract', 'plugin-contract.d.ts'), 'utf8')
  assert.equal(rootContract, pkgContract, 'Contract copies must be byte-for-byte identical')
  assert.equal(rootContract, STARTER_PLUGIN_CONTRACT_DTS, 'STARTER_PLUGIN_CONTRACT_DTS must match disk contract')
  assert.ok(rootContract.split('\n').length < 150, `Contract exceeds 150 lines (${rootContract.split('\n').length})`)
  assert.ok(rootContract.includes('PluginToolDef'), 'Expected PluginToolDef in contract')
  assert.ok(rootContract.includes('registerTool'), 'Expected registerTool in contract')

  // 3. Comments retirement & 6-plugin byte-sync + inline SVGs
  assert.equal(
    existsSync(path.join(REPO_ROOT, '.canvas', 'plugins', 'comments.ts')),
    false,
    'Expected duplicate .canvas/plugins/comments.ts deleted',
  )
  assert.ok(
    !STARTER_PLUGINS_CONFIG_JSON.includes('"comments"'),
    'Expected comments removed from STARTER_PLUGINS_CONFIG_JSON',
  )
  assert.equal(STARTER_PLUGIN_FILES.length, 6, 'Expected 6 starter plugins')
  for (const entry of STARTER_PLUGIN_FILES) {
    const disk = readFileSync(path.join(REPO_ROOT, '.canvas', 'plugins', entry.filename), 'utf8')
    assert.equal(disk, entry.content, `Plugin ${entry.filename} out of byte-sync with starterPlugins.ts`)
    assert.ok(disk.includes('<svg'), `Plugin ${entry.filename} must contain inline <svg> icon markup`)
  }
  const lensSrc = readFileSync(path.join(REPO_ROOT, '.canvas', 'plugins', 'a11y-layout-lens.ts'), 'utf8')
  assert.ok(lensSrc.includes('let overlayEnabled = false'), 'Expected a11y-layout-lens overlayEnabled = false')

  // 4. SVG sanitizer XSS checks
  const win = new Window()
  const prevDomParser = (globalThis as { DOMParser?: typeof DOMParser }).DOMParser
  const prevNode = (globalThis as { Node?: typeof Node }).Node
  ;(globalThis as { DOMParser?: unknown }).DOMParser = win.DOMParser
  ;(globalThis as { Node?: unknown }).Node = win.Node
  try {
    const clean = sanitizeInlineSvg(
      '<svg viewBox="0 0 24 24" onclick="alert(1)"><script>alert(1)</script><foreignObject><div>bad</div></foreignObject><path d="M12 2L2 12" stroke="currentColor" onmouseover="evil()"/></svg>',
    )
    assert.ok(clean, 'Expected valid SVG path preserved')
    assert.ok(!clean!.includes('<script') && !clean!.includes('onclick') && !clean!.includes('onmouseover'))
    assert.ok(!clean!.includes('foreignObject') && clean!.includes('<path'))

    const rejected = sanitizeInlineSvg('<svg><rect href="javascript:alert(1)" /></svg>')
    assert.ok(!rejected || !rejected.includes('javascript:'))

    const overlay = sanitizeStageOverlaySvg(
      '<g><rect x="0" y="0" width="10" height="10" onclick="x()"/><script>bad()</script></g>',
    )
    assert.ok(overlay && overlay.includes('<rect') && !overlay.includes('onclick') && !overlay.includes('<script'))
  } finally {
    ;(globalThis as { DOMParser?: unknown }).DOMParser = prevDomParser
    ;(globalThis as { Node?: unknown }).Node = prevNode
  }

  // 5. Security & Native restoration wiring checks
  const dock = readFileSync(path.join(REPO_ROOT, 'src', 'components', 'PluginDock.tsx'), 'utf8')
  assert.equal(dock.includes('allow-same-origin'), false, 'PluginDock must never use allow-same-origin')
  assert.ok(dock.includes('registerTool'), 'Expected registerTool wiring in PluginDock')

  const stage = readFileSync(path.join(REPO_ROOT, 'src', 'components', 'Stage.tsx'), 'utf8')
  assert.equal(stage.includes('commentsPluginEnabled'), false, 'Stage.tsx must not gate CanvasComments behind plugin')
  assert.ok(stage.includes('<CanvasComments'), 'Expected unconditional <CanvasComments /> in Stage.tsx')
  assert.ok(stage.includes('<PluginRailTools'), 'Expected <PluginRailTools /> in Stage.tsx')

  const activityPanel = readFileSync(path.join(REPO_ROOT, 'src', 'components', 'ActivityPanel.tsx'), 'utf8')
  assert.ok(
    activityPanel.includes('value="comments"') && activityPanel.includes('<CommentsPanel'),
    'Expected comments tab in ActivityPanel',
  )

  const commentsPanel = readFileSync(path.join(REPO_ROOT, 'src', 'components', 'CommentsPanel.tsx'), 'utf8')
  assert.ok(commentsPanel.includes('data-slot="comments-panel"'), 'Expected data-slot="comments-panel"')

  const sideRail = readFileSync(path.join(REPO_ROOT, 'src', 'components', 'SideRail.tsx'), 'utf8')
  assert.ok(sideRail.includes("onOpen('comments')"), 'Expected comments button in SideRail')
  assert.ok(sideRail.includes('data-slot="plugin-tool-button"'), 'Expected data-slot="plugin-tool-button"')

  const canvasPage = readFileSync(path.join(REPO_ROOT, 'src', 'pages', 'CanvasPage.tsx'), 'utf8')
  assert.ok(canvasPage.includes('data-slot="write-conflict-banner"'), 'Expected writeConflict banner in CanvasPage')

  // 6. Deterministic element ID stamping check
  const sampleHtml = '<!doctype html><html><body><section><button>Click Me</button></section></body></html>'
  const stamped = stampElementRoscoId(sampleHtml, 'body > section:nth-of-type(1) > button:nth-of-type(1)')
  assert.ok(
    stamped && stamped.changed && isElementId(stamped.elementId),
    'Expected 6-char [a-z0-9]{6} elementId stamped',
  )
  const second = stampElementRoscoId(stamped.html, 'body > section:nth-of-type(1) > button:nth-of-type(1)')
  assert.ok(second && !second.changed && second.elementId === stamped.elementId, 'Expected idempotent re-stamp')

  // 7. Pruned dead files absent
  for (const dead of [
    'src/components/ui/tile.tsx',
    'src/lib/safeTarget.ts',
    'src/lib/i18n/en/home.ts',
    'src/lib/i18n/pt-BR/home.ts',
  ]) {
    assert.equal(existsSync(path.join(REPO_ROOT, dead)), false, `Expected pruned dead file ${dead} removed`)
  }
}

async function runDynamicPhase9(): Promise<void> {
  const tempRoot = mkdtempSync(path.join(tmpdir(), 'rosco-phase9-'))
  const wsRoot = path.join(tempRoot, 'workspace')
  const registryPath = path.join(tempRoot, 'workspaces.json')
  const pluginsHomeDir = path.join(tempRoot, 'plugins-home')
  mkdirSync(wsRoot, { recursive: true })
  mkdirSync(pluginsHomeDir, { recursive: true })
  initializeStarterWorkspace(wsRoot)
  writeFileSync(
    registryPath,
    JSON.stringify({ version: 1, activeRoot: wsRoot, workspaces: [{ path: wsRoot, name: 'P9 Test' }] }, null, 2),
    'utf8',
  )

  let serverProc: ChildProcess | null = null
  let ws: WsRecorder | null = null
  let mockSiteServer: http.Server | null = null

  try {
    const port = await getFreePort()
    const srv = await startTestServer({ port, workspaceRoot: wsRoot, registryPath, pluginsHomeDir })
    serverProc = srv.proc
    ws = await connectWs(srv.wsUrl)

    // 1. 6 plugins, no comments
    const pluginsRes = await requestJson<{ plugins: Array<{ id: string }> }>(srv.baseUrl, '/api/plugins')
    assert.equal(pluginsRes.status, 200)
    assert.equal(pluginsRes.data.plugins.length, 6)
    assert.equal(
      pluginsRes.data.plugins.some((p) => p.id === 'comments'),
      false,
    )

    // 2. Stamp element-id + comment + reply + move anchor (preserving elementOrigin & moving reply) + resolve/reopen
    await requestJson(srv.baseUrl, '/api/artifacts/p9-note-card', {
      method: 'PUT',
      body: JSON.stringify({
        html: '<!doctype html><html><body><section><h2>Unstamped Title</h2><p>Body copy</p></section></body></html>',
        intent: 'Create p9 unstamped artifact',
      }),
    })
    const elemIdRes = await requestJson<{ elementId: string }>(srv.baseUrl, '/api/frames/p9-note-card/element-id', {
      method: 'POST',
      body: JSON.stringify({ selector: 'body > section:nth-of-type(1) > h2:nth-of-type(1)' }),
    })
    assert.equal(elemIdRes.status, 200)
    assert.ok(isElementId(elemIdRes.data.elementId), `Expected 6-char elementId, got ${elemIdRes.data.elementId}`)

    const commentRes = await requestJson<{ id: string; elementId?: string; elementOrigin?: { x: number; y: number } }>(
      srv.baseUrl,
      '/api/frames/p9-note-card/comments',
      {
        method: 'POST',
        body: JSON.stringify({
          selector: 'body > section:nth-of-type(1) > h2:nth-of-type(1)',
          text: 'Check heading spacing',
          x: 42,
          y: 28,
          elementOrigin: { x: 20, y: 16 },
          from: 'Phase9 Tester',
        }),
      },
    )
    assert.equal(commentRes.status, 200)
    assert.equal(commentRes.data.elementId, elemIdRes.data.elementId)

    const replyRes = await requestJson<{ id: string; parentId?: string }>(
      srv.baseUrl,
      `/api/comments/${commentRes.data.id}/replies`,
      {
        method: 'POST',
        body: JSON.stringify({ text: 'Agreed, adjusting now', from: 'Phase9 Reviewer' }),
      },
    )
    assert.equal(replyRes.status, 200)
    assert.equal(replyRes.data.parentId, commentRes.data.id)

    const moveRes = await requestJson<{
      id: string
      x?: number
      y?: number
      elementOrigin?: { x: number; y: number }
    }>(srv.baseUrl, `/api/comments/${commentRes.data.id}/anchor`, {
      method: 'PATCH',
      body: JSON.stringify({
        frameId: 'p9-note-card',
        elementId: elemIdRes.data.elementId,
        x: 64,
        y: 48,
        elementOrigin: { x: 24, y: 20 },
      }),
    })
    assert.equal(moveRes.status, 200)
    assert.equal(moveRes.data.x, 64)
    assert.deepEqual(moveRes.data.elementOrigin, { x: 24, y: 20 })

    const resolvedRes = await requestJson<{ resolvedAt?: number; resolvedBy?: string }>(
      srv.baseUrl,
      `/api/comments/${commentRes.data.id}/resolve`,
      { method: 'POST', body: JSON.stringify({ from: 'Phase9 Resolver', resolved: true }) },
    )
    assert.equal(resolvedRes.status, 200)
    assert.ok(resolvedRes.data.resolvedAt)
    assert.equal(resolvedRes.data.resolvedBy, 'Phase9 Resolver')

    const reopenedRes = await requestJson<{ resolvedAt?: number }>(
      srv.baseUrl,
      `/api/comments/${commentRes.data.id}/resolve`,
      { method: 'POST', body: JSON.stringify({ from: 'Phase9 Resolver', resolved: false }) },
    )
    assert.equal(reopenedRes.status, 200)
    assert.equal(reopenedRes.data.resolvedAt, undefined, 'Expected comment reopened cleanly')

    // 3. Single-axis PATCH /api/layout + Undo/Redo roundtrip
    const layoutBefore = await requestJson<{ positions: Record<string, { x: number; y: number }> }>(
      srv.baseUrl,
      '/api/layout',
    )
    const startPos = layoutBefore.data.positions['artifacts/starter.html'] ?? { x: 0, y: 0 }
    const singleAxisPatch = await requestJson<{ ok: boolean; positions: Record<string, { x: number; y: number }> }>(
      srv.baseUrl,
      '/api/layout',
      {
        method: 'PATCH',
        body: JSON.stringify({ frameId: 'starter', x: startPos.x + 120 }),
      },
    )
    assert.equal(singleAxisPatch.status, 200)
    assert.equal(singleAxisPatch.data.positions['artifacts/starter.html']?.x, startPos.x + 120)
    assert.equal(singleAxisPatch.data.positions['artifacts/starter.html']?.y, startPos.y)

    const undoLayout = await requestJson<{ ok: boolean; aiUndo: { redoCount?: number } }>(srv.baseUrl, '/api/undo-ai', {
      method: 'POST',
      body: '{}',
    })
    assert.equal(undoLayout.status, 200)
    assert.ok((undoLayout.data.aiUndo.redoCount ?? 0) >= 1)
    const layoutReverted = await requestJson<{ positions: Record<string, { x: number; y: number }> }>(
      srv.baseUrl,
      '/api/layout',
    )
    assert.equal(layoutReverted.data.positions['artifacts/starter.html']?.x, startPos.x)

    const redoLayout = await requestJson<{ ok: boolean }>(srv.baseUrl, '/api/redo-ai', { method: 'POST', body: '{}' })
    assert.equal(redoLayout.status, 200)
    const layoutRedone = await requestJson<{ positions: Record<string, { x: number; y: number }> }>(
      srv.baseUrl,
      '/api/layout',
    )
    assert.equal(layoutRedone.data.positions['artifacts/starter.html']?.x, startPos.x + 120)

    // 4. Coalesced bulk token import undo/redo
    const undoBeforeTok = (await requestJson<{ count: number }>(srv.baseUrl, '/api/undo-ai')).data.count
    const importIntent = 'Import Studio Phase 9 test tokens'
    await requestJson(srv.baseUrl, '/api/canvases/default/tokens', {
      method: 'POST',
      body: JSON.stringify({
        tokens: [{ name: '--p9-accent', type: 'color', value: '#2255aa' }],
        intent: importIntent,
      }),
    })
    await requestJson(srv.baseUrl, '/api/canvases/default/tokens', {
      method: 'POST',
      body: JSON.stringify({
        tokens: [{ name: '--p9-bg', type: 'color', value: '#f8fafc' }],
        intent: importIntent,
      }),
    })
    const undoAfterTok = (await requestJson<{ count: number }>(srv.baseUrl, '/api/undo-ai')).data.count
    assert.equal(
      undoAfterTok,
      undoBeforeTok + 1,
      'Expected two rapid token batches with same intent to coalesce into 1 entry',
    )

    const undoTok = await requestJson<{ ok: boolean }>(srv.baseUrl, '/api/undo-ai', { method: 'POST', body: '{}' })
    assert.equal(undoTok.status, 200)
    const tokensAfterUndo = readFileSync(path.join(wsRoot, 'design-system', 'tokens.css'), 'utf8')
    assert.equal(tokensAfterUndo.includes('--p9-accent'), false)
    assert.equal(tokensAfterUndo.includes('--p9-bg'), false)

    const redoTok = await requestJson<{ ok: boolean }>(srv.baseUrl, '/api/redo-ai', { method: 'POST', body: '{}' })
    assert.equal(redoTok.status, 200)
    const tokensAfterRedo = readFileSync(path.join(wsRoot, 'design-system', 'tokens.css'), 'utf8')
    assert.ok(tokensAfterRedo.includes('--p9-accent') && tokensAfterRedo.includes('--p9-bg'))

    // 5. /api/imports/discover route validation + ephemeral HTTP crawl
    const badDiscover = await requestJson<{ ok: boolean }>(srv.baseUrl, '/api/imports/discover', {
      method: 'POST',
      body: JSON.stringify({ url: 'file:///etc/passwd' }),
    })
    assert.equal(badDiscover.status, 400)

    const mockPort = await getFreePort()
    mockSiteServer = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html' })
      res.end(
        '<!doctype html><html><head><title>Mock Brand</title></head><body><a href="/pricing">Pricing</a><a href="/about">About Us</a><a href="https://external.example.org/out">Out</a></body></html>',
      )
    })
    await new Promise<void>((resolve) => mockSiteServer!.listen(mockPort, '127.0.0.1', resolve))
    const discoverOk = await requestJson<{ ok: boolean; title: string; pages: Array<{ pathname: string }> }>(
      srv.baseUrl,
      '/api/imports/discover',
      {
        method: 'POST',
        body: JSON.stringify({ url: `http://127.0.0.1:${mockPort}/` }),
      },
    )
    assert.equal(discoverOk.status, 200)
    assert.equal(discoverOk.data.title, 'Mock Brand')
    const paths = new Set(discoverOk.data.pages.map((p) => p.pathname))
    assert.ok(paths.has('/pricing') && paths.has('/about'), 'Expected same-origin discovered paths')
    assert.equal(
      [...paths].some((p) => p.includes('external')),
      false,
      'Expected cross-origin links filtered out',
    )

    // 6. Never pollute repo root .canvas/ui-theme.css
    assert.equal(
      existsSync(path.join(REPO_ROOT, '.canvas', 'ui-theme.css')),
      false,
      'Repo root .canvas/ui-theme.css must not exist',
    )
  } finally {
    await ws?.close()
    await stopServer(serverProc)
    if (mockSiteServer) {
      await new Promise<void>((resolve) => mockSiteServer!.close(() => resolve()))
    }
    rmSync(tempRoot, { recursive: true, force: true })
  }
}

async function main(): Promise<void> {
  verifyStaticPhase9()
  await runDynamicPhase9()
  console.log(
    '✓ Phase 9 verification passed (audit, contract parity, SVG sanitizer, comments, left-rail tools, layout/token undo+redo, imports discover)',
  )
}

await main()
