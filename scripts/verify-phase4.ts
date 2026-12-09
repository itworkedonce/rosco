import assert from 'node:assert/strict'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import {
  fastContentHash,
  flushFileToDisk,
  initializeStarterWorkspace,
  isBunFastPath,
} from '../packages/design-engine/src/index.ts'
import type { AiUndoState, WorkspaceInfo } from '../shared/types.ts'

interface WsEnvelope {
  type: string
  [key: string]: unknown
}

async function getFreePort(): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    const srv = createServer()
    srv.unref()
    srv.on('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address()
      if (!addr || typeof addr === 'string') {
        srv.close(() => reject(new Error('Failed to allocate ephemeral TCP port')))
        return
      }
      const chosen = addr.port
      srv.close((err) => {
        if (err) reject(err)
        else resolve(chosen)
      })
    })
  })
}

async function sleep(ms: number): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, ms))
}

async function waitFor<T>(
  predicate: () => T | null | undefined | Promise<T | null | undefined>,
  timeoutMs: number,
  label: string,
): Promise<T> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const hit = await predicate()
    if (hit !== null && hit !== undefined) return hit
    await sleep(20)
  }
  throw new Error(`Timed out waiting for ${label} after ${timeoutMs}ms`)
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<{ status: number; data: T }> {
  const res = await fetch(url, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  })
  const data = (await res.json()) as T
  return { status: res.status, data }
}

function starterHtmlWithCopy(headline: string, marker = ''): string {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>${headline}</title>
    <link rel="stylesheet" href="../tokens.css" />
    <style>
      body {
        margin: 0;
        padding: var(--space-6);
        background-color: var(--color-bg);
        color: var(--color-text);
        font-family: var(--font-sans);
      }
    </style>
  </head>
  <body>
    <main data-rosco-id="root">
      <h1 data-rosco-id="headline">${headline}</h1>
      <p data-rosco-id="marker">${marker}</p>
    </main>
  </body>
</html>
`
}

async function main(): Promise<void> {
  const tmpRoot = mkdtempSync(path.join(tmpdir(), 'sc-phase4-verify-'))
  const wsA = path.join(tmpRoot, 'ws-a')
  const wsB = path.join(tmpRoot, 'ws-b')
  const registryPath = path.join(tmpRoot, 'workspaces.json')
  mkdirSync(wsA, { recursive: true })
  mkdirSync(wsB, { recursive: true })

  // Seed wsA as an active design workspace; keep wsB completely empty.
  initializeStarterWorkspace(wsA)

  const port = await getFreePort()
  const baseUrl = `http://127.0.0.1:${port}`
  const wsUrl = `ws://127.0.0.1:${port}/ws`

  const stderrLines: string[] = []
  let child: ChildProcessWithoutNullStreams | null = null
  let ws: WebSocket | null = null

  try {
    // Verify fast Bun.write / Bun.hash IO directly on a throwaway temp file before starting HTTP loop checks.
    assert.equal(isBunFastPath(), true, 'Expected Bun.hash and Bun.write fast path under Bun')
    const fastProbePath = path.join(tmpRoot, 'fast-probe.html')
    const fastT0 = performance.now()
    await flushFileToDisk(fastProbePath, '<!doctype html><html><body>fast</body></html>')
    const fastFlushMs = performance.now() - fastT0
    assert.ok(fastFlushMs < 3, `Expected direct flushFileToDisk < 3ms, measured ${fastFlushMs.toFixed(3)}ms`)
    const hashA = fastContentHash('alpha')
    const hashB = fastContentHash('alpha')
    assert.equal(hashA, hashB, 'Expected deterministic fastContentHash')

    child = spawn('bun', ['run', 'server/index.ts'], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        PORT: String(port),
        HOST: '127.0.0.1',
        WORKSPACE_ROOT: wsA,
        WORKSPACE_REGISTRY_PATH: registryPath,
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk: string) => {
      for (const line of chunk.split(/\r?\n/)) {
        if (line.trim()) stderrLines.push(line)
      }
    })

    // Wait for server readiness via /api/workspace
    const initialData = await waitFor(
      async () => {
        try {
          const { status, data } = await fetchJson<
            WorkspaceInfo & { aiUndo: AiUndoState; echoSuppressedCount: number }
          >(`${baseUrl}/api/workspace`)
          return status === 200 ? data : null
        } catch {
          return null
        }
      },
      8000,
      'server startup',
    )
    assert.equal(initialData.workspaceRoot, wsA)
    assert.equal(initialData.readiness.needsInit, false)
    assert.ok(
      initialData.recent.some((entry) => entry.path === wsA),
      'Expected wsA in recent registry',
    )

    // Connect WebSocket client and join default canvas
    const wsMessages: WsEnvelope[] = []
    ws = new WebSocket(wsUrl)
    await new Promise<void>((resolve, reject) => {
      if (!ws) {
        reject(new Error('WebSocket missing'))
        return
      }
      ws.addEventListener('open', () => resolve(), { once: true })
      ws.addEventListener('error', () => reject(new Error('WebSocket connection error')), { once: true })
    })
    ws.addEventListener('message', (event: MessageEvent) => {
      if (typeof event.data !== 'string') return
      try {
        const parsed = JSON.parse(event.data) as WsEnvelope
        wsMessages.push(parsed)
      } catch {
        /* ignore malformed ws frame */
      }
    })
    ws.send(
      JSON.stringify({
        type: 'join',
        canvasId: 'default',
        clientId: 'verify-p4',
        name: 'Phase4 Verifier',
        kind: 'user',
      }),
    )
    await waitFor(() => wsMessages.find((m) => m.type === 'init'), 4000, 'WebSocket init handshake')

    // 1. Runtime workspace switching + watcher teardown check
    const switchCheckpoint = wsMessages.length
    const switchRes = await fetchJson<{
      ok: boolean
      workspace: WorkspaceInfo
      canvas: { frames: unknown[] }
      aiUndo: AiUndoState
    }>(`${baseUrl}/api/workspace/switch`, {
      method: 'POST',
      body: JSON.stringify({ path: wsB }),
    })
    assert.equal(switchRes.status, 200)
    assert.equal(switchRes.data.ok, true)
    assert.equal(switchRes.data.workspace.workspaceRoot, wsB)
    assert.equal(switchRes.data.workspace.readiness.needsInit, true)
    assert.equal(switchRes.data.canvas.frames.length, 0, 'Empty workspace must not inject fallback frames')
    assert.equal(switchRes.data.aiUndo.count, 0)

    const wsSwitchedMsg = await waitFor(
      () => wsMessages.slice(switchCheckpoint).find((m) => m.type === 'workspace:switched'),
      3000,
      'workspace:switched broadcast',
    )
    assert.equal((wsSwitchedMsg.workspace as WorkspaceInfo).workspaceRoot, wsB)

    const registryDisk = JSON.parse(readFileSync(registryPath, 'utf8')) as { recent: Array<{ path: string }> }
    assert.equal(registryDisk.recent[0]?.path, wsB, 'Expected switched workspace first in registry')
    assert.ok(
      registryDisk.recent.some((entry) => entry.path === wsA),
      'Expected previous workspace kept in registry',
    )

    // Touch old workspace wsA files to verify prior fs.watch handles were completely closed.
    const leakCheckpoint = wsMessages.length
    writeFileSync(
      path.join(wsA, 'design-system', 'artifacts', 'starter.html'),
      starterHtmlWithCopy('Leaked Old WS'),
      'utf8',
    )
    writeFileSync(
      path.join(wsA, 'design-system', 'artifacts', 'leak-probe.html'),
      starterHtmlWithCopy('Leak Probe'),
      'utf8',
    )
    await sleep(260)
    const leakedEvents = wsMessages
      .slice(leakCheckpoint)
      .filter((m) => m.type === 'frame:updated' || m.type === 'frame:created' || m.type === 'frame:deleted')
    assert.equal(
      leakedEvents.length,
      0,
      `Expected 0 leaked watcher events from wsA, got ${JSON.stringify(leakedEvents)}`,
    )

    // 2. One-click starter initialization on empty workspace
    const initCheckpoint = wsMessages.length
    const initRes = await fetchJson<{
      ok: boolean
      createdFiles: string[]
      workspace: WorkspaceInfo
      canvas: { frames: Array<{ id: string }> }
      aiUndo: AiUndoState
    }>(`${baseUrl}/api/workspace/init`, { method: 'POST' })
    assert.equal(initRes.status, 200)
    assert.equal(initRes.data.ok, true)
    assert.equal(initRes.data.workspace.readiness.needsInit, false)
    assert.ok(initRes.data.createdFiles.length >= 4, 'Expected starter design-system files created')
    assert.ok(
      initRes.data.canvas.frames.some((f) => f.id === 'starter'),
      'Expected starter frame loaded',
    )

    await waitFor(
      () =>
        wsMessages
          .slice(initCheckpoint)
          .find((m) => m.type === 'workspace:switched' && !(m.workspace as WorkspaceInfo).readiness.needsInit),
      3000,
      'workspace:switched after starter init',
    )

    // 3. Fast flush & hash-verified echo suppression + genuine external edit propagation
    const starterPathB = path.join(wsB, 'design-system', 'artifacts', 'starter.html')
    const echoCheckpoint = wsMessages.length
    const echoHtml = starterHtmlWithCopy('Echo Check Title', 'echo-v1')
    const putEchoRes = await fetchJson<{ ok: boolean }>(`${baseUrl}/api/artifacts/starter`, {
      method: 'PUT',
      body: JSON.stringify({ html: echoHtml, intent: 'Echo suppression test' }),
    })
    assert.equal(putEchoRes.status, 200)
    assert.equal(putEchoRes.data.ok, true)
    assert.equal(readFileSync(starterPathB, 'utf8'), echoHtml, 'Expected starter.html flushed immediately to disk')

    await sleep(260)
    const echoFrameMsgs = wsMessages.slice(echoCheckpoint).filter((m) => m.type === 'frame:updated')
    assert.equal(
      echoFrameMsgs.length,
      1,
      `Expected exactly 1 WS broadcast (no echo duplicate), got ${echoFrameMsgs.length}`,
    )

    const afterEchoInfo = await fetchJson<WorkspaceInfo & { echoSuppressedCount: number }>(`${baseUrl}/api/workspace`)
    assert.ok(
      afterEchoInfo.data.echoSuppressedCount >= 1,
      `Expected echoSuppressedCount >= 1, got ${afterEchoInfo.data.echoSuppressedCount}`,
    )

    const externalCheckpoint = wsMessages.length
    const externalHtml = starterHtmlWithCopy('External Disk Change', 'external-v1')
    writeFileSync(starterPathB, externalHtml, 'utf8')
    const externalMsg = await waitFor(
      () => wsMessages.slice(externalCheckpoint).find((m) => m.type === 'frame:updated'),
      3000,
      'external disk write frame:updated broadcast',
    )
    assert.ok(JSON.stringify(externalMsg).includes('External Disk Change'))

    // 4. Intent-tagged AI undo ring buffer (20-entry cap) + <1ms rollback
    let html21 = ''
    for (let i = 1; i <= 22; i += 1) {
      const nextHtml = starterHtmlWithCopy(`AI Edit ${i}`, `Phase4 Edit ${i}`)
      if (i === 21) html21 = nextHtml
      const editRes = await fetchJson<{ ok: boolean; aiUndo: AiUndoState }>(`${baseUrl}/api/artifacts/starter`, {
        method: 'PUT',
        body: JSON.stringify({ html: nextHtml, intent: `AI edit ${i}` }),
      })
      assert.equal(editRes.status, 200)
      assert.equal(editRes.data.ok, true)
    }

    const cappedState = await fetchJson<AiUndoState>(`${baseUrl}/api/undo-ai`)
    assert.equal(cappedState.status, 200)
    assert.equal(cappedState.data.count, 20, 'Expected ring buffer capped at 20 entries')
    assert.equal(cappedState.data.latest?.intent, 'AI edit 22')
    assert.equal(
      cappedState.data.entries[cappedState.data.entries.length - 1]?.intent,
      'AI edit 3',
      'Expected oldest retained intent to be AI edit 3',
    )

    // Create new artifact via PUT -> undo must delete newly created file in < 1ms
    const tempPathB = path.join(wsB, 'design-system', 'artifacts', 'temp-undo.html')
    const createTempRes = await fetchJson<{ ok: boolean; aiUndo: AiUndoState }>(`${baseUrl}/api/artifacts/temp-undo`, {
      method: 'PUT',
      body: JSON.stringify({
        html: starterHtmlWithCopy('Temp Undo Frame', 'temporary'),
        intent: 'Create temp undo frame',
      }),
    })
    assert.equal(createTempRes.status, 200)
    assert.equal(createTempRes.data.aiUndo.count, 20)
    assert.equal(createTempRes.data.aiUndo.latest?.intent, 'Create temp undo frame')
    assert.equal(existsSync(tempPathB), true)

    const undoNewCheckpoint = wsMessages.length
    const undoNewRes = await fetchJson<{
      ok: boolean
      revertedIntent?: string
      revertedFiles: string[]
      durationMs: number
      aiUndo: AiUndoState
    }>(`${baseUrl}/api/undo-ai`, { method: 'POST' })
    assert.equal(undoNewRes.status, 200)
    assert.equal(undoNewRes.data.ok, true)
    assert.equal(undoNewRes.data.revertedIntent, 'Create temp undo frame')
    assert.ok(undoNewRes.data.durationMs < 1, `Expected undo < 1ms, got ${undoNewRes.data.durationMs}ms`)
    assert.equal(existsSync(tempPathB), false, 'Expected newly created temp-undo.html removed after undo')

    await waitFor(
      () => wsMessages.slice(undoNewCheckpoint).find((m) => m.type === 'frame:deleted' && m.frameId === 'temp-undo'),
      3000,
      'frame:deleted after AI undo of created frame',
    )

    const undoEditCheckpoint = wsMessages.length
    const undoEditRes = await fetchJson<{
      ok: boolean
      revertedIntent?: string
      revertedFiles: string[]
      durationMs: number
      aiUndo: AiUndoState
    }>(`${baseUrl}/api/undo-ai`, { method: 'POST' })
    assert.equal(undoEditRes.status, 200)
    assert.equal(undoEditRes.data.ok, true)
    assert.equal(undoEditRes.data.revertedIntent, 'AI edit 22')
    assert.ok(undoEditRes.data.durationMs < 1, `Expected undo < 1ms, got ${undoEditRes.data.durationMs}ms`)
    assert.equal(undoEditRes.data.aiUndo.count, 18)
    assert.equal(undoEditRes.data.aiUndo.latest?.intent, 'AI edit 21')
    assert.equal(readFileSync(starterPathB, 'utf8'), html21, 'Expected starter.html restored to AI edit 21')

    await waitFor(
      () =>
        wsMessages
          .slice(undoEditCheckpoint)
          .find((m) => m.type === 'frame:updated' && JSON.stringify(m).includes('Phase4 Edit 21')),
      3000,
      'frame:updated after AI undo of edit 22',
    )
    await waitFor(
      () =>
        wsMessages
          .slice(undoEditCheckpoint)
          .find((m) => m.type === 'ai:undo-state' && (m.aiUndo as AiUndoState).count === 18),
      3000,
      'ai:undo-state broadcast after AI undo',
    )

    // 5. Live promote (.data.yaml flush ordering) & single-write token async mutations
    const promoteHtml = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Promote Check</title>
    <link rel="stylesheet" href="../tokens.css" />
  </head>
  <body>
    <main data-rosco-id="pmain">
      <h1 data-rosco-id="ptitle" data-field="hero.title">Stale Fallback</h1>
    </main>
  </body>
</html>
`
    const livePromoteRes = await fetchJson<{
      name: string
      dataPath?: string
      artifacts: Array<{ id: string }>
      aiUndo: AiUndoState
    }>(`${baseUrl}/api/artifacts/promote`, {
      method: 'POST',
      body: JSON.stringify({
        name: 'p4-promote',
        projections: ['web', 'slides'],
        data: { hero: { title: 'Live Promoted Title' } },
        htmlByProjection: { web: promoteHtml, slides: promoteHtml },
        intent: 'Promote p4-promote with data',
      }),
    })
    assert.equal(livePromoteRes.status, 200)
    assert.ok(
      readFileSync(path.join(wsB, 'design-system', 'artifacts', 'p4-promote.web.html'), 'utf8').includes(
        'Live Promoted Title',
      ),
      'Expected p4-promote.web.html to sync .data.yaml deterministically',
    )
    assert.ok(
      readFileSync(path.join(wsB, 'design-system', 'artifacts', 'p4-promote.slides.html'), 'utf8').includes(
        'Live Promoted Title',
      ),
      'Expected p4-promote.slides.html to sync .data.yaml deterministically',
    )

    const tokenEchoCheckpoint = wsMessages.length
    const createTokenRes = await fetchJson<{
      results: Array<{ name: string; result: string }>
      tokens: Array<{ name: string; value: string }>
    }>(`${baseUrl}/api/canvases/default/tokens`, {
      method: 'POST',
      body: JSON.stringify({
        tokens: [{ name: '--color-p4-temp', type: 'color', value: '#0ea5e9', themes: { dark: '#38bdf8' } }],
        intent: 'Create temp phase4 token',
      }),
    })
    assert.equal(createTokenRes.status, 200)
    assert.equal(createTokenRes.data.results[0]?.result, 'created')
    const tokensCssB = path.join(wsB, 'design-system', 'tokens.css')
    assert.ok(readFileSync(tokensCssB, 'utf8').includes('--color-p4-temp: #0ea5e9;'))

    const updateTokenRes = await fetchJson<{
      result: { name: string; result: string }
    }>(`${baseUrl}/api/canvases/default/tokens/--color-p4-temp`, {
      method: 'PUT',
      body: JSON.stringify({
        value: '#0284c7',
        themes: { dark: '#7dd3fc' },
        intent: 'Update temp phase4 token',
      }),
    })
    assert.equal(updateTokenRes.status, 200)
    assert.equal(updateTokenRes.data.result.result, 'updated')
    assert.ok(readFileSync(tokensCssB, 'utf8').includes('--color-p4-temp: #0284c7;'))
    await sleep(150)
    const tokenBroadcasts = wsMessages.slice(tokenEchoCheckpoint).filter((m) => m.type === 'tokens')
    assert.equal(
      tokenBroadcasts.length,
      2,
      `Expected exactly 2 token broadcasts (create + update, zero watcher echo), got ${tokenBroadcasts.length}`,
    )

    const undoTokenRes = await fetchJson<{ ok: boolean; durationMs: number; revertedIntent?: string }>(
      `${baseUrl}/api/undo-ai`,
      { method: 'POST' },
    )
    assert.equal(undoTokenRes.status, 200)
    assert.equal(undoTokenRes.data.ok, true)
    assert.equal(undoTokenRes.data.revertedIntent, 'Update temp phase4 token')
    assert.ok(undoTokenRes.data.durationMs < 1, `Expected token undo < 1ms, got ${undoTokenRes.data.durationMs}ms`)
    assert.ok(readFileSync(tokensCssB, 'utf8').includes('--color-p4-temp: #0ea5e9;'))

    console.log('\n=== Phase 4 End-to-End Verification Results ===')
    console.log(`  - Direct Bun.write probe:           ${fastFlushMs.toFixed(3)} ms (< 3 ms)`)
    console.log(`  - Workspace switch ws-a -> ws-b:    0 leaked watcher events`)
    console.log(`  - Echo suppressions recorded:       ${afterEchoInfo.data.echoSuppressedCount}`)
    console.log(`  - Ring buffer cap after 23 edits:   20/20`)
    console.log(`  - Undo create frame durationMs:     ${undoNewRes.data.durationMs.toFixed(3)} ms (< 1 ms)`)
    console.log(`  - Undo modify frame durationMs:     ${undoEditRes.data.durationMs.toFixed(3)} ms (< 1 ms)`)
  } finally {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.close()
    }
    if (child && child.exitCode === null) {
      child.kill('SIGTERM')
      await Promise.race([new Promise<void>((resolve) => child?.once('exit', () => resolve())), sleep(1500)])
      if (child.exitCode === null) {
        child.kill('SIGKILL')
      }
    }
    if (stderrLines.length > 0) {
      console.error('Server stderr summary:', stderrLines.slice(-10).join('\n'))
    }
    rmSync(tmpRoot, { recursive: true, force: true })
  }
}

main().catch((err: unknown) => {
  console.error('verify-phase4 failed:', err)
  process.exit(1)
})
