import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import WebSocket from 'ws'
import { Window } from 'happy-dom'
import {
  AiUndoRingBuffer,
  DesignEngine,
  applyBatchDomPatch,
  renderPreviewDocument,
  renderStandaloneDocument,
} from '../packages/design-engine/src/index.ts'
import { expandRoscoUseTagsInHtml } from '../server/componentStore.ts'
import type { ComponentDef } from '../shared/components.ts'
import { readUiTheme, writeUiTheme } from '../server/uiThemeStore.ts'
import { sanitizeUiThemeCss } from '../shared/uiThemeSanitize.ts'
import { layerPlacement } from '../src/frame-runtime/drop.ts'
import { moveElement } from '../src/lib/layers.ts'
import { PluginBridgeRateLimiter } from '../src/lib/pluginMessageGate.ts'
import { isUiThemeResetBypassActive } from '../src/lib/uiTheme.ts'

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
      /* server starting */
    }
    await new Promise((r) => setTimeout(r, 80))
  }
  throw new Error(`Timed out waiting for ${baseUrl}/healthz`)
}

interface WsRecorder {
  events: Array<{ type: string; [key: string]: unknown }>
  waitFor: (predicate: (msg: { type: string; [key: string]: unknown }) => boolean, timeoutMs?: number) => Promise<void>
  close: () => Promise<void>
}

async function connectWs(wsUrl: string, clientId: string): Promise<WsRecorder> {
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
          clientId,
          name: clientId,
          kind: 'user',
        }),
      )
      resolve()
    })
    ws.once('error', reject)
  })

  const recorder: WsRecorder = {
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
  await recorder.waitFor((m) => m.type === 'init', 5000)
  return recorder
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

function assertDomain1Unit(): void {
  const ring = new AiUndoRingBuffer(20)
  const filePath = path.resolve('/tmp/fake-starter.html')
  ring.push('ai:hero', new Map([[filePath, '<div>AI initial</div>']]))
  for (let i = 0; i < 25; i += 1) {
    ring.push(`ui:nudge:${i}`, new Map([[filePath, `<div>Step ${i}</div>`]]), {
      coalesceKey: 'ui-frame:starter',
      coalesceWindowMs: 800,
    })
  }
  assert.equal(ring.size(), 2, '25 rapid coalesced edits must produce 1 undo entry and keep AI edit')
  const state = ring.getState()
  assert.equal(state.entries[1]?.intent, 'ai:hero')
  const popped = ring.pop()
  assert.ok(popped)
  assert.equal(popped.files.get(filePath), '<div>Step 0</div>', 'Coalesced entry must retain pre-burst snapshot')
}

function assertDomain2Unit(): void {
  const domWin = new Window()
  Object.assign(globalThis, {
    DOMParser: domWin.DOMParser,
    CSS: domWin.CSS,
    Element: domWin.Element,
    HTMLElement: domWin.HTMLElement,
    Node: domWin.Node,
  })
  try {
    // 1. placeInFlow with fromFlow: true must strip stale position: absolute and offsets
    const movedHtml = `<!doctype html><html><body>
    <section id="flex" style="display: flex; gap: 12px;">
      <div id="a" style="width: 100px">A</div>
      <div id="b" style="position: absolute; top: 120px; left: 80px; right: 10px; bottom: 5px; inset: 4px; translate: 12px 6px;">B</div>
    </section>
  </body></html>`
    const moved = moveElement(
      movedHtml,
      '#b',
      { selector: '#a', place: 'before' },
      { order: '0', fromFlow: true, flexItem: true },
    )
    assert.ok(moved, 'moveElement returned null')
    const afterFlow = moved.html
    assert.equal(afterFlow.includes('position: absolute'), false, 'placeInFlow must strip position: absolute')
    assert.equal(afterFlow.includes('top: 120px'), false, 'placeInFlow must strip top offset')
    assert.equal(afterFlow.includes('left: 80px'), false, 'placeInFlow must strip left offset')
    assert.equal(afterFlow.includes('inset:'), false, 'placeInFlow must strip inset offset')
    assert.equal(afterFlow.includes('translate:'), false, 'placeInFlow must strip translate')
  } finally {
    void domWin.close()
  }

  // 2. layerPlacement (frame runtime) returns flow cleanup for both floating and
  //    non-floating children moved into Flex/Grid boxes via the Layers rail
  const layerWin = new Window()
  const g = globalThis as Record<string, unknown>
  const prevDocument = g.document
  const prevComputed = g.getComputedStyle
  layerWin.document.write(`<!doctype html><html><body>
    <div id="src-rel" style="position: relative; left: 30px; translate: 10px 0">R</div>
    <div id="src-abs" style="position: absolute; left: 30px; top: 12px">A</div>
    <section id="flex-box" style="display: flex"><div id="flex-kid">K</div></section>
    <section id="grid-box" style="display: grid"></section>
  </body></html>`)
  Object.assign(globalThis, {
    document: layerWin.document,
    getComputedStyle: layerWin.getComputedStyle.bind(layerWin),
  })
  try {
    const relIntoFlex = layerPlacement('#src-rel', { selector: '#flex-box', place: 'inside' })
    assert.deepEqual(relIntoFlex, { order: '0', fromFlow: true, flexItem: true }, 'non-floating → flex must normalize')
    const relIntoGrid = layerPlacement('#src-rel', { selector: '#grid-box', place: 'inside' })
    assert.deepEqual(relIntoGrid, { order: '0', fromFlow: true, flexItem: false }, 'non-floating → grid must normalize')
    const absBeforeKid = layerPlacement('#src-abs', { selector: '#flex-kid', place: 'before' })
    assert.deepEqual(absBeforeKid, { order: '0', fromFlow: false, flexItem: true }, 'floating → flex must re-flow')
  } finally {
    Object.assign(globalThis, { document: prevDocument, getComputedStyle: prevComputed })
    void layerWin.close()
  }

  // 3. patcher.ts reorder_node strips stale absolute positioning into Flex/Grid parents (inline and CSS rule)
  const patchDoc = `<!doctype html><html><head><style>.grid-target { display: grid; grid-template-columns: 1fr 1fr; }</style></head><body>
    <div id="stage">
      <div id="floating-card" data-rosco-id="floating-card" style="position: absolute; top: 90px; left: 45px; translate: 5px 10px; width: 120px;">Card</div>
      <section id="grid-sec" data-rosco-id="grid-sec" class="grid-target"></section>
    </div>
  </body></html>`
  const writtenFiles: Record<string, string> = {}
  const patchRes = applyBatchDomPatch({
    artifact: {
      id: 'test-art',
      name: 'test-art',
      projection: 'design',
      htmlPath: '/tmp/test-art.html',
      sha256: 'abc',
    },
    html: patchDoc,
    artifactsDir: '/tmp',
    writeFile: (absPath, content) => {
      writtenFiles[absPath] = content
    },
    operations: [
      {
        op: 'reorder_node',
        id: 'floating-card',
        targetId: 'grid-sec',
        place: 'inside',
      },
    ],
  })
  assert.equal(patchRes.ok, true, `reorder_node failed: ${patchRes.reason ?? ''}`)
  const updatedHtml = writtenFiles[path.resolve('/tmp/test-art.html')] ?? ''
  assert.equal(updatedHtml.includes('position: absolute'), false, 'reorder_node must strip position: absolute in Grid')
  assert.equal(updatedHtml.includes('top: 90px'), false, 'reorder_node must strip top in Grid')
  assert.equal(updatedHtml.includes('left: 45px'), false, 'reorder_node must strip left in Grid')
  assert.equal(updatedHtml.includes('width: 120px'), true, 'reorder_node must keep non-positioning width')
}

async function assertDomain3Unit(tempRoot: string): Promise<void> {
  const outerHtml = `<style>@scope { :scope { display: block; border: 1px solid #ddd; } .badge { color: teal; } }</style>
<div class="outer-card"><h3 data-rosco-prop="title">Fallback Title</h3><div class="badge"><slot name="badge">DEFAULT_BADGE</slot></div><div class="body"><slot><p>Default slot body</p></slot></div></div>`
  const innerHtml = `<style>@scope { :scope { display: inline-flex; background: #111; color: #fff; } }</style>
<span class="pill" data-rosco-prop="label">Pill</span>`

  const components = new Map<string, string>([
    ['outer-card', outerHtml],
    ['inner-pill', innerHtml],
  ])
  const hostHtml = `<!doctype html><html><head><link rel="stylesheet" href="../tokens.css" /></head><body>
    <rosco-use component="outer-card" title="Audit Title">
      <span slot="badge">P0_BADGE</span>
      <rosco-use component="inner-pill" label="Nested Active"></rosco-use>
    </rosco-use>
  </body></html>`

  const preview = renderPreviewDocument({
    frameId: 'slot-test',
    html: hostHtml,
    tokensCss: ':root { --brand: #2563eb; }',
    components,
    includeRuntime: false,
    includeLiveWs: false,
  })
  assert.equal(preview.includes('<rosco-use'), false, 'renderPreviewDocument must expand all nested <rosco-use>')
  assert.ok(preview.includes('Audit Title'), 'Outer prop must bind to data-rosco-prop')
  assert.ok(preview.includes('P0_BADGE'), 'Named slot="badge" content must project')
  assert.ok(preview.includes('Nested Active'), 'Nested <rosco-use> inside default slot must expand recursively')
  assert.ok(preview.includes('@scope (.rosco-comp-outer-card)'), 'Outer @scope CSS must hoist')
  assert.ok(preview.includes('@scope (.rosco-comp-inner-pill)'), 'Inner @scope CSS must hoist')

  const toDef = (id: string, fileHtml: string): ComponentDef => {
    const css = /<style>([\s\S]*?)<\/style>/.exec(fileHtml)?.[1] ?? ''
    return {
      id,
      name: id,
      description: '',
      template: fileHtml.replace(/<style>[\s\S]*?<\/style>/, '').trim(),
      css,
      rawCss: css,
      head: [],
      props: [],
      slots: [],
      rev: 3,
      mainFrameId: null,
      history: [],
      createdAt: 0,
      updatedAt: 0,
      updatedBy: 'verify-phase8',
    }
  }
  const expanded = expandRoscoUseTagsInHtml(hostHtml, [toDef('outer-card', outerHtml), toDef('inner-pill', innerHtml)])
  assert.equal(expanded.changed, true, 'expandRoscoUseTagsInHtml must report a change')
  const expandedMap = expanded.html
  assert.equal(expandedMap.includes('<rosco-use'), false, 'expandRoscoUseTagsInHtml must expand nested <rosco-use>')
  assert.ok(expandedMap.includes('P0_BADGE'), 'expandRoscoUseTagsInHtml must preserve named slots')
  assert.ok(expandedMap.includes('Nested Active'), 'expandRoscoUseTagsInHtml must expand nested slot components')
  assert.ok(expandedMap.includes('data-rosco-instance="inner-pill"'), 'Nested instances must be stamped')

  // Verify DesignEngine component watcher dependency closure re-emits artifact:upserted for nested edits
  const wsDir = path.join(tempRoot, 'engine-watch-test')
  mkdirSync(path.join(wsDir, 'design-system', 'components'), { recursive: true })
  mkdirSync(path.join(wsDir, 'design-system', 'artifacts'), { recursive: true })
  writeFileSync(path.join(wsDir, 'design-system', 'tokens.css'), ':root { --brand: #111; }\n', 'utf8')
  writeFileSync(path.join(wsDir, 'design-system', 'components', 'outer-card.html'), outerHtml, 'utf8')
  writeFileSync(path.join(wsDir, 'design-system', 'components', 'inner-pill.html'), innerHtml, 'utf8')
  writeFileSync(
    path.join(wsDir, 'design-system', 'artifacts', 'screen.html'),
    `<!doctype html><html><body><rosco-use component="outer-card"><rosco-use component="inner-pill" label="Watch"></rosco-use></rosco-use></body></html>`,
    'utf8',
  )

  const engine = new DesignEngine(wsDir)
  try {
    engine.startWatch()
    const upsertedIds: string[] = []
    engine.subscribe((ev) => {
      if (ev.type === 'artifact:upserted') upsertedIds.push(ev.artifact.id)
    })
    // let fs.watch arm before the edit lands
    await new Promise((r) => setTimeout(r, 150))
    writeFileSync(
      path.join(wsDir, 'design-system', 'components', 'inner-pill.html'),
      `<style>@scope { :scope { display: inline-flex; color: #0f0; } }</style><span data-rosco-prop="label">Updated</span>`,
      'utf8',
    )
    const deadline = Date.now() + 3000
    while (Date.now() < deadline && !upsertedIds.includes('screen')) {
      await new Promise((r) => setTimeout(r, 40))
    }
    assert.ok(
      upsertedIds.includes('screen'),
      'Editing nested component must re-emit artifact:upserted for host artifact',
    )
  } finally {
    engine.close()
  }
}

function assertDomain5Unit(): void {
  const limiter = new PluginBridgeRateLimiter(60, 1000)
  for (let i = 0; i < 60; i += 1) {
    assert.equal(limiter.allow('runaway-plugin', 10_000 + i), true, `Call ${i} should be allowed`)
  }
  assert.equal(limiter.allow('runaway-plugin', 10_100), false, '61st call inside 1000ms window must be rate-limited')
  assert.equal(limiter.allow('other-plugin', 10_100), true, 'Other plugin quota must stay isolated')
  assert.equal(limiter.allow('runaway-plugin', 11_100), true, 'Calls allowed once sliding window advances')

  const pluginDock = readFileSync(path.join(REPO_ROOT, 'src/components/PluginDock.tsx'), 'utf8')
  assert.ok(pluginDock.includes('sandbox="allow-scripts"'), 'PluginDock must keep strict sandbox="allow-scripts"')
  assert.equal(pluginDock.includes('allow-same-origin'), false, 'PluginDock must never use allow-same-origin')
  assert.ok(pluginDock.includes('ev.source !== expectedWin'), 'PluginDock must verify ev.source === expectedWin')
  assert.ok(pluginDock.includes('PluginBridgeRateLimiter'), 'PluginDock must use PluginBridgeRateLimiter')
  assert.ok(pluginDock.includes("addEventListener('error'"), 'Sandbox must install global error listener')
  assert.ok(
    pluginDock.includes("addEventListener('unhandledrejection'"),
    'Sandbox must install unhandledrejection listener',
  )
}

async function assertDomain6Unit(tempRoot: string): Promise<void> {
  // Valid CSS stays untouched byte-for-byte
  const cleanCss = ':root { --ui-accent: #0f766e; }\n[data-slot="brand-logo"] { display: none; }\n'
  const cleanRes = sanitizeUiThemeCss(cleanCss)
  assert.equal(cleanRes.css, cleanCss)
  assert.equal(cleanRes.modified, false)

  // Malicious </style>, unclosed comment, unbalanced braces, and dialog/toast lockout
  const brokenCss = `/* unclosed comment? no close yet */\nbody { pointer-events: none !important; }\n[role="dialog"] { display: none !important; }\n:root { --x: 1; }\n}\n.open-rule { color: red;\n/* trailing unclosed\n</style><script>alert(1)</script>`
  const fixedRes = sanitizeUiThemeCss(brokenCss)
  assert.equal(fixedRes.modified, true)
  assert.equal(/<\/style/i.test(fixedRes.css), false, 'Must strip </style breakout')
  assert.ok(fixedRes.css.includes('*/'), 'Must close unclosed comment')
  assert.ok(fixedRes.css.includes('rosco-ui-lockout-guard'), 'Must inject lockout safeguard when lockout detected')
  assert.equal(fixedRes.css.includes('display: none'), false, 'Must neutralize dialog display: none lockout')

  // Disk write & passive read sanitization
  const uiThemeDir = path.join(tempRoot, 'ui-theme-sanitize-test')
  mkdirSync(path.join(uiThemeDir, '.canvas'), { recursive: true })
  writeFileSync(path.join(uiThemeDir, '.canvas', 'ui-theme.css'), '[role="dialog"] { display: none; } </style>', 'utf8')
  const readBack = readUiTheme(uiThemeDir)
  assert.equal(readBack.exists, true)
  assert.equal(/<\/style/i.test(readBack.css), false)
  assert.equal(readBack.css.includes('display: none'), false)

  await writeUiTheme(uiThemeDir, ':root { --ui-radius: 6px; ')
  const repairedDisk = readFileSync(path.join(uiThemeDir, '.canvas', 'ui-theme.css'), 'utf8')
  assert.ok(repairedDisk.endsWith('}'), 'writeUiTheme must auto-close unbalanced brace')

  assert.equal(isUiThemeResetBypassActive('?reset-ui'), true)
  const localCopilotSrc = readFileSync(path.join(REPO_ROOT, 'src/lib/localCopilot.ts'), 'utf8')
  const promptBarSrc = readFileSync(path.join(REPO_ROOT, 'src/components/PromptBar.tsx'), 'utf8')
  assert.ok(
    localCopilotSrc.includes('cancelLocalCopilotPrompt'),
    'localCopilot.ts must export cancelLocalCopilotPrompt',
  )
  assert.ok(promptBarSrc.includes('cancelLocalCopilotPrompt'), 'PromptBar.tsx must wire cancelLocalCopilotPrompt')

  // Verify standalone render unit directly preserves tokens + @scope + data URIs
  const standaloneHtml = renderStandaloneDocument({
    html: '<!doctype html><html><head><link rel="stylesheet" href="../tokens.css" /></head><body><img src="./assets/logo.png" /></body></html>',
    tokensCss:
      '/* @rosco-fonts:start */\n@font-face { font-family: "Test"; src: url("/assets/fonts/t.woff2"); }\n/* @rosco-fonts:end */\n:root { --accent: red; }',
    components: new Map(),
    resolveAssetDataUri: (url) =>
      url.includes('logo.png') ? 'data:image/png;base64,AA==' : 'data:font/woff2;base64,BB==',
  })
  assert.equal(standaloneHtml.includes('href="../tokens.css"'), false, 'Must remove relative tokens.css link')
  assert.ok(standaloneHtml.includes('@rosco-fonts:start'), 'Must preserve @rosco-fonts block')
  assert.ok(standaloneHtml.includes('data:image/png;base64,AA=='), 'Must inline img asset URL')
  assert.ok(standaloneHtml.includes('data:font/woff2;base64,BB=='), 'Must inline CSS font url()')
}

async function main(): Promise<void> {
  const tempRoot = mkdtempSync(path.join(tmpdir(), 'sc-phase8-'))
  const workspaceRoot = path.join(tempRoot, 'workspace')
  const registryPath = path.join(tempRoot, 'workspaces.json')
  const pluginsHomeDir = path.join(tempRoot, 'plugins-home')
  mkdirSync(path.join(workspaceRoot, 'assets', 'fonts'), { recursive: true })
  mkdirSync(path.join(workspaceRoot, 'design-system', 'components'), { recursive: true })
  mkdirSync(path.join(workspaceRoot, 'design-system', 'artifacts'), { recursive: true })
  mkdirSync(pluginsHomeDir, { recursive: true })

  // Run fast unit checks first
  assertDomain1Unit()
  assertDomain2Unit()
  await assertDomain3Unit(tempRoot)
  assertDomain5Unit()
  await assertDomain6Unit(tempRoot)

  // Prepare live workspace fixtures before booting server
  const badgePng = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 1])
  const fontBytes = Buffer.from([119, 79, 70, 50, 0, 1, 2, 3])
  writeFileSync(path.join(workspaceRoot, 'assets', 'badge.png'), badgePng)
  writeFileSync(path.join(workspaceRoot, 'assets', 'fonts', 'mono-test.woff2'), fontBytes)
  writeFileSync(
    path.join(workspaceRoot, 'design-system', 'components', 'outer-card.html'),
    `<style>@scope { :scope { display: block; padding: 16px; } }</style><article class="outer-card"><h2 data-rosco-prop="heading">Card</h2><slot name="badge"></slot><slot></slot></article>`,
    'utf8',
  )
  writeFileSync(
    path.join(workspaceRoot, 'design-system', 'components', 'inner-pill.html'),
    `<style>@scope { :scope { display: inline-flex; border-radius: 999px; } }</style><span data-rosco-prop="label">Pill</span>`,
    'utf8',
  )
  writeFileSync(
    path.join(workspaceRoot, 'design-system', 'tokens.css'),
    `/* @rosco-fonts:start */\n@font-face { font-family: "MonoTest"; src: url("/assets/fonts/mono-test.woff2") format("woff2"); }\n/* @rosco-fonts:end */\n\n:root {\n  --surface-bg: #ffffff;\n  --brand-accent: #2563eb;\n}\n`,
    'utf8',
  )
  writeFileSync(
    path.join(workspaceRoot, 'design-system', 'artifacts', 'starter.html'),
    `<!doctype html><html><head><link rel="stylesheet" href="../tokens.css" /></head><body>
      <main id="main" style="background: var(--surface-bg);">
        <img src="./assets/badge.png" alt="Badge" />
        <rosco-use component="outer-card" heading="Standalone OK">
          <span slot="badge">BADGE_SLOT</span>
          <rosco-use component="inner-pill" label="INNER_SLOT"></rosco-use>
        </rosco-use>
      </main>
    </body></html>`,
    'utf8',
  )

  // Hanging HTTP server for Domain 6 timeout tests
  const hangSockets = new Set<net.Socket>()
  const hangPort = await getFreePort()
  const hangServer = http.createServer((_req, _res) => {
    // Intentionally never respond to simulate stalled local LLM endpoint
  })
  hangServer.on('connection', (sock) => {
    hangSockets.add(sock)
    sock.on('close', () => hangSockets.delete(sock))
  })
  await new Promise<void>((resolve) => hangServer.listen(hangPort, '127.0.0.1', resolve))
  const deadPort = await getFreePort()

  let serverProc: Bun.Subprocess<'ignore', 'pipe', 'pipe'> | null = null
  let wsClientA: WsRecorder | null = null
  let wsClientB: WsRecorder | null = null

  try {
    const port = await getFreePort()
    const started = await startTestServer({ port, workspaceRoot, registryPath, pluginsHomeDir })
    serverProc = started.proc
    const { baseUrl, wsUrl } = started

    wsClientA = await connectWs(wsUrl, 'client-a')
    wsClientB = await connectWs(wsUrl, 'client-b')

    // --- Live Domain 1: Undo coalescing + self-echo exclusion ---
    const aiRes = await fetch(`${baseUrl}/api/artifacts/starter`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        html: `<!doctype html><html><head><link rel="stylesheet" href="../tokens.css" /></head><body><main id="main" data-step="ai-baseline"><img src="./assets/badge.png" /><rosco-use component="outer-card" heading="Standalone OK"><span slot="badge">BADGE_SLOT</span><rosco-use component="inner-pill" label="INNER_SLOT"></rosco-use></rosco-use></main></body></html>`,
        intent: 'ai:baseline',
      }),
    })
    assert.equal(aiRes.status, 200)

    // Deterministically drain the ai-baseline broadcast on both clients before clearing
    // so an in-flight baseline frame:updated cannot be miscounted as a client-a self-echo.
    const isAiBaseline = (m: { type: string; [key: string]: unknown }) =>
      m.type === 'frame:updated' && (m.frame as { html?: string } | undefined)?.html?.includes('ai-baseline') === true
    await Promise.all([wsClientA.waitFor(isAiBaseline, 5000), wsClientB.waitFor(isAiBaseline, 5000)])

    wsClientA.events.length = 0
    wsClientB.events.length = 0

    // 25 rapid PATCH /api/frames/starter from client-a (simulating continuous drag/nudge)
    for (let i = 0; i < 25; i += 1) {
      const r = await fetch(`${baseUrl}/api/frames/starter`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          html: `<!doctype html><html><head><link rel="stylesheet" href="../tokens.css" /></head><body><main id="main" data-step="drag-${i}"><img src="./assets/badge.png" /><rosco-use component="outer-card" heading="Standalone OK"><span slot="badge">BADGE_SLOT</span><rosco-use component="inner-pill" label="INNER_SLOT"></rosco-use></rosco-use></main></body></html>`,
          actor: { clientId: 'client-a', name: 'client-a', kind: 'user' },
        }),
      })
      assert.equal(r.status, 200)
    }

    await wsClientB.waitFor(
      (m) =>
        m.type === 'frame:updated' && (m.frame as { html?: string } | undefined)?.html?.includes('drag-24') === true,
    )
    const aSelfEchoes = wsClientA.events.filter((m) => m.type === 'frame:updated')
    assert.equal(aSelfEchoes.length, 0, 'Originator client-a must NOT receive frame:updated self-echoes')

    // Rapid ui-edit frame + ui-edit token calls with actor client-a
    const uiEditRes = await fetch(`${baseUrl}/api/frames/starter/ui-edit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        html: `<!doctype html><html><head><link rel="stylesheet" href="../tokens.css" /></head><body><main id="main" data-step="ui-edit-1"><img src="./assets/badge.png" /><rosco-use component="outer-card" heading="Standalone OK"><span slot="badge">BADGE_SLOT</span><rosco-use component="inner-pill" label="INNER_SLOT"></rosco-use></rosco-use></main></body></html>`,
        actor: { clientId: 'client-a', name: 'client-a', kind: 'user' },
      }),
    })
    assert.equal(uiEditRes.status, 200)

    const tokenEditRes = await fetch(`${baseUrl}/api/canvases/default/tokens/ui-edit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: '--brand-accent',
        value: '#ef4444',
        actor: { clientId: 'client-a', name: 'client-a', kind: 'user' },
      }),
    })
    assert.equal(tokenEditRes.status, 200)

    const undoStateRes = await fetch(`${baseUrl}/api/undo-ai`)
    const undoState = (await undoStateRes.json()) as { count: number; entries: Array<{ intent: string }> }
    assert.ok(undoState.count < 10, `Coalesced burst must keep undo ring compact, got ${undoState.count}`)

    // --- Live Domain 4: Standalone HTML export ---
    const exportGet = await fetch(`${baseUrl}/api/frames/starter/export.html`)
    assert.equal(exportGet.status, 200)
    const exportedHtml = await exportGet.text()
    assert.equal(exportedHtml.includes('<rosco-use'), false, 'Standalone export must expand all <rosco-use>')
    assert.equal(
      exportedHtml.includes('href="../tokens.css"'),
      false,
      'Standalone export must strip broken tokens.css link',
    )
    assert.ok(exportedHtml.includes('Standalone OK'), 'Standalone export must retain outer prop')
    assert.ok(exportedHtml.includes('BADGE_SLOT'), 'Standalone export must retain named slot override')
    assert.ok(exportedHtml.includes('INNER_SLOT'), 'Standalone export must expand nested slot component')
    assert.ok(exportedHtml.includes('@scope (.rosco-comp-outer-card)'), 'Standalone export must include outer @scope')
    assert.ok(exportedHtml.includes('@scope (.rosco-comp-inner-pill)'), 'Standalone export must include inner @scope')
    assert.ok(exportedHtml.includes('@rosco-fonts:start'), 'Standalone export must inline @rosco-fonts header block')
    assert.ok(exportedHtml.includes('data:image/png;base64,'), 'Standalone export must inline ./assets/badge.png')
    assert.ok(
      exportedHtml.includes('data:font/woff2;base64,'),
      'Standalone export must inline /assets/fonts/mono-test.woff2',
    )

    const exportPost = await fetch(`${baseUrl}/api/frames/starter/export.html?download=1`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        html: `<!doctype html><html><body><rosco-use component="inner-pill" label="DRAFT_POST"></rosco-use></body></html>`,
      }),
    })
    assert.equal(exportPost.status, 200)
    assert.ok((exportPost.headers.get('content-disposition') ?? '').includes('attachment'))
    const draftExportHtml = await exportPost.text()
    assert.ok(draftExportHtml.includes('DRAFT_POST'), 'POST /export.html must export supplied draft HTML')

    // --- Live Domain 5: Asset/font CORS & OPTIONS preflight ---
    const corsRoutes = [
      '/assets/badge.png',
      '/_preview/assets/badge.png',
      '/assets/fonts/mono-test.woff2',
      '/_preview/assets/fonts/mono-test.woff2',
    ]
    for (const route of corsRoutes) {
      const getRes = await fetch(`${baseUrl}${route}`, { headers: { Origin: 'null' } })
      assert.equal(getRes.status, 200, `GET ${route} failed`)
      assert.equal(getRes.headers.get('access-control-allow-origin'), '*', `Missing ACAO on ${route}`)
      assert.equal(getRes.headers.get('cross-origin-resource-policy'), 'cross-origin', `Missing CORP on ${route}`)

      const optRes = await fetch(`${baseUrl}${route}`, { method: 'OPTIONS', headers: { Origin: 'null' } })
      assert.equal(optRes.status, 204, `OPTIONS ${route} should return 204`)
      assert.equal(optRes.headers.get('access-control-allow-origin'), '*', `Missing ACAO on OPTIONS ${route}`)
    }

    // --- Live Domain 6: Copilot fault recovery ---
    const badSchemeChat = await fetch(`${baseUrl}/api/copilot/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'file:///etc/passwd', body: '{}' }),
    })
    assert.equal(badSchemeChat.status, 400, 'Non-HTTP scheme must fail with 400')

    const hangChat = await fetch(`${baseUrl}/api/copilot/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: `http://127.0.0.1:${hangPort}/v1/chat/completions`, body: '{}', timeoutMs: 250 }),
    })
    assert.equal(hangChat.status, 504, 'Stalled upstream must fail with 504 Gateway Timeout')

    const deadChat = await fetch(`${baseUrl}/api/copilot/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: `http://127.0.0.1:${deadPort}/v1/chat/completions`, body: '{}' }),
    })
    assert.equal(deadChat.status, 502, 'Closed local socket must fail with 502 Bad Gateway')

    const hangPing = await fetch(`${baseUrl}/api/copilot/ping`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: `http://127.0.0.1:${hangPort}/`, timeoutMs: 200 }),
    })
    assert.equal(hangPing.status, 200)
    const hangPingJson = (await hangPing.json()) as { reachable: boolean; timedOut?: boolean }
    assert.equal(hangPingJson.reachable, false)
    assert.equal(hangPingJson.timedOut, true)

    console.log('\n=== Phase 8 Verification Passed ===')
    console.log('- Domain 1 (Undo coalescing & WS self-echo/monotonic guards): OK')
    console.log('- Domain 2 (Box-model-aware Flex/Grid placement & reorder cleanup): OK')
    console.log('- Domain 3 (Recursive <rosco-use> slots, @scope & nested watcher reload): OK')
    console.log('- Domain 4 (Standalone HTML export with expanded slots, tokens & data-URI assets/fonts): OK')
    console.log('- Domain 5 (Sandbox ev.source/origin/error/rate-limit & asset CORS/OPTIONS): OK')
    console.log('- Domain 6 (Malformed CSS sanitization/lockout guard & Copilot 400/502/504 recovery): OK')
  } finally {
    if (wsClientA) await wsClientA.close().catch(() => {})
    if (wsClientB) await wsClientB.close().catch(() => {})
    if (serverProc) {
      serverProc.kill('SIGTERM')
      await serverProc.exited.catch(() => {})
    }
    for (const sock of hangSockets) sock.destroy()
    await new Promise<void>((resolve) => hangServer.close(() => resolve()))
    if (existsSync(tempRoot)) {
      rmSync(tempRoot, { recursive: true, force: true })
    }
  }
}

main().catch((err: unknown) => {
  console.error('verify-phase8 failed:', err)
  process.exit(1)
})
