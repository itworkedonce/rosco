import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import WebSocket from 'ws'
import { parseCopilotUiThemeProposal } from '../src/lib/localCopilot.ts'
import { isUiThemeResetBypassActive, UI_THEME_PRESETS } from '../src/lib/uiTheme.ts'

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
          clientId: 'verify-phase7',
          name: 'Phase 7 Verifier',
          kind: 'user',
        }),
      )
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
          const timer = setTimeout(() => resolve(), 40)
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

function readRepoFile(relPath: string): string {
  return readFileSync(path.join(REPO_ROOT, relPath), 'utf8')
}

function assertStaticGuardrails(): void {
  // 1. All 10 semantic data-slot hooks
  const slotChecks: Array<{ slot: string; files: string[] }> = [
    { slot: 'data-slot="app-shell"', files: ['src/pages/CanvasPage.tsx'] },
    { slot: "'side-rail'", files: ['src/components/SideRail.tsx'] },
    { slot: 'data-slot="brand-logo"', files: ['src/components/Logo.tsx', 'src/pages/CanvasPage.tsx'] },
    {
      slot: 'data-slot="panel-icon"',
      files: ['src/components/ui/panel.tsx', 'src/components/SideRail.tsx', 'src/components/LayersPanel.tsx'],
    },
    { slot: 'data-slot="header-controls"', files: ['src/components/SessionHeaderControls.tsx'] },
    { slot: 'data-slot="layers-panel"', files: ['src/components/LayersPanel.tsx'] },
    { slot: 'data-slot="tokens-panel"', files: ['src/components/TokensPanel.tsx'] },
    {
      slot: 'data-slot="inspector"',
      files: ['src/components/Inspector.tsx', 'src/components/ElementPanel.tsx', 'src/components/PagePanel.tsx'],
    },
    { slot: 'data-slot="activity-panel"', files: ['src/components/ActivityPanel.tsx'] },
    { slot: 'data-slot="prompt-bar"', files: ['src/components/PromptBar.tsx'] },
  ]
  for (const check of slotChecks) {
    for (const file of check.files) {
      const content = readRepoFile(file)
      assert.ok(content.includes(check.slot), `Expected ${check.slot} in ${file}`)
    }
  }
  assert.ok(
    readRepoFile('src/components/SideRail.tsx').includes('data-slot="side-rail"'),
    'Expected data-slot="side-rail" on docked SideRail wrapper',
  )

  // 2. All 10 --ui-* CSS variables + prefers-reduced-transparency + [data-panel-root] in styles.css
  const stylesCss = readRepoFile('src/styles.css')
  for (const cssVar of [
    '--ui-surface-bg',
    '--ui-surface-elevated',
    '--ui-backdrop-blur',
    '--ui-border-color',
    '--ui-rail-width',
    '--ui-left-drawer-width',
    '--ui-right-drawer-width',
    '--ui-panel-padding',
    '--ui-radius',
    '--ui-accent',
  ]) {
    assert.ok(stylesCss.includes(cssVar), `Expected ${cssVar} in src/styles.css`)
  }
  assert.ok(
    stylesCss.includes('@media (prefers-reduced-transparency: reduce)'),
    'Expected @media (prefers-reduced-transparency: reduce) in src/styles.css',
  )
  assert.ok(stylesCss.includes('[data-panel-root]'), 'Expected [data-panel-root] selector in src/styles.css')

  // 3. PagesPanel & Panel compatibility
  const panelTsx = readRepoFile('src/components/ui/panel.tsx')
  assert.ok(panelTsx.includes('data-panel-root'), 'Expected data-panel-root on Panel root div')
  const pagesPanel = readRepoFile('src/components/PagesPanel.tsx')
  const closestMatches = pagesPanel.match(/closest(?:<[^>]+>)?\('\[data-panel-root\], \[data-slot="panel"\]'\)/g) ?? []
  assert.equal(closestMatches.length, 2, 'Expected both PagesPanel closest() calls updated to [data-panel-root]')

  // 4. Explicit document.body portals
  for (const portalFile of [
    'src/components/ui/modal.tsx',
    'src/components/ui/popover.tsx',
    'src/components/ui/dropdown-menu.tsx',
    'src/components/ui/context-menu.tsx',
    'src/components/ui/select.tsx',
    'src/components/ui/tooltip.tsx',
    'src/components/ui/alert-dialog.tsx',
  ]) {
    const content = readRepoFile(portalFile)
    assert.ok(
      content.includes("container={typeof document !== 'undefined' ? document.body : undefined}"),
      `Expected explicit document.body portal container in ${portalFile}`,
    )
  }
  const toastTsx = readRepoFile('src/components/ui/toast.tsx')
  assert.ok(
    toastTsx.includes('createPortal') && toastTsx.includes('document.body'),
    'Expected Toast to portal to document.body via createPortal',
  )

  // 5. 5-tab Settings preserved & untouched schemas/microkernel
  const settingsModal = readRepoFile('src/components/SettingsModal.tsx')
  const settingsPage = readRepoFile('src/pages/Settings.tsx')
  for (const tab of ['general', 'appearance', 'fonts', 'agents', 'plugins']) {
    assert.ok(settingsModal.includes(`value="${tab}"`), `Expected ${tab} tab in SettingsModal.tsx`)
    assert.ok(settingsPage.includes(`'${tab}'`), `Expected ${tab} tab in Settings.tsx`)
  }
  assert.ok(
    readRepoFile('src/lib/copilotSettings.ts').includes("COPILOT_SETTINGS_STORAGE_KEY = 'rosco:local-copilot'"),
    'Expected copilotSettings schema intact',
  )
  assert.ok(
    readRepoFile('src/lib/agentSettings.ts').includes("AGENT_SETTINGS_STORAGE_KEY = 'rosco:agent-settings'"),
    'Expected agentSettings schema intact',
  )
  assert.ok(
    readRepoFile('src/components/AgentsSettingsPane.tsx').includes('Rosco Agent Provider'),
    'Expected AgentsSettingsPane intact',
  )
  const pluginDock = readRepoFile('src/components/PluginDock.tsx')
  assert.ok(pluginDock.includes('sandbox="allow-scripts"'), 'Expected strict PluginDock sandbox')
  assert.equal(pluginDock.includes('allow-same-origin'), false, 'PluginDock must never allow-same-origin')

  // 6. .agents/rules/ui-slots.md completeness
  const uiSlotsDoc = readRepoFile('.agents/rules/ui-slots.md')
  for (const docToken of [
    '.canvas/ui-theme.css',
    '?reset-ui',
    'get_ui_theme',
    'update_ui_theme',
    'app-shell',
    'side-rail',
    'brand-logo',
    'panel-icon',
    'header-controls',
    'layers-panel',
    'tokens-panel',
    'inspector',
    'activity-panel',
    'prompt-bar',
    '--ui-surface-bg',
    '--ui-accent',
  ]) {
    assert.ok(uiSlotsDoc.includes(docToken), `Expected "${docToken}" documented in .agents/rules/ui-slots.md`)
  }

  // 7. Zero static Bun.* across src/, server/, packages/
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
  for (const root of ['src', 'server', 'packages']) walkTs(path.join(REPO_ROOT, root))
  assert.deepEqual(staticBunHits, [], `Found forbidden static Bun.* references:\n${staticBunHits.join('\n')}`)

  // 8. Ensure repo root does NOT have .canvas/ui-theme.css
  assert.equal(
    existsSync(path.join(REPO_ROOT, '.canvas', 'ui-theme.css')),
    false,
    'Repo root must NOT contain .canvas/ui-theme.css',
  )
}

function assertUnitHelpers(): void {
  // isUiThemeResetBypassActive
  assert.equal(isUiThemeResetBypassActive(''), false)
  assert.equal(isUiThemeResetBypassActive('?page=home'), false)
  assert.equal(isUiThemeResetBypassActive('?reset-ui'), true)
  assert.equal(isUiThemeResetBypassActive('?reset-ui=1'), true)
  assert.equal(isUiThemeResetBypassActive('?reset-ui=true'), true)
  assert.equal(isUiThemeResetBypassActive('?reset-ui=0'), false)
  assert.equal(isUiThemeResetBypassActive('?reset-ui=false'), false)

  // UI_THEME_PRESETS
  const presetIds = UI_THEME_PRESETS.map((p) => p.id)
  assert.deepEqual(presetIds, ['default', 'frosted-glass', 'compact-studio'])
  const frosted = UI_THEME_PRESETS.find((p) => p.id === 'frosted-glass')!
  assert.ok(frosted.css.includes('backdrop-filter'))
  assert.ok(frosted.css.includes('prefers-reduced-transparency: reduce'))
  const compact = UI_THEME_PRESETS.find((p) => p.id === 'compact-studio')!
  assert.ok(compact.css.includes('--ui-rail-width: 34px'))
  assert.ok(compact.css.includes('--ui-left-drawer-width: 232px'))
  assert.ok(compact.css.includes('--ui-right-drawer-width: 256px'))

  // parseCopilotUiThemeProposal
  const jsonThemeReply =
    'Here is a purple accent:\n```json\n{"uiThemeCss": ":root { --ui-accent: #7c3aed; }", "intent": "Purple accent"}\n```'
  const parsedJsonTheme = parseCopilotUiThemeProposal(jsonThemeReply, 'Fallback intent')
  assert.ok(parsedJsonTheme)
  assert.equal(parsedJsonTheme.css, ':root { --ui-accent: #7c3aed; }')
  assert.equal(parsedJsonTheme.intent, 'Purple accent')
  assert.equal(parsedJsonTheme.reset, undefined)

  const jsonResetReply = '```json\n{"uiThemeReset": true, "intent": "Reset UI"}\n```'
  const parsedJsonReset = parseCopilotUiThemeProposal(jsonResetReply, 'Reset')
  assert.ok(parsedJsonReset)
  assert.equal(parsedJsonReset.reset, true)
  assert.equal(parsedJsonReset.css, '')

  const cssBlockReply = 'Try this:\n```css\n[data-slot="brand-logo"] { display: none; }\n```'
  const parsedCssTheme = parseCopilotUiThemeProposal(cssBlockReply, 'Hide logo')
  assert.ok(parsedCssTheme)
  assert.ok(parsedCssTheme.css.includes('[data-slot="brand-logo"]'))
  assert.equal(parsedCssTheme.intent, 'Hide logo')

  const plainCssReply = '```css\n.card { color: red; }\n```'
  assert.equal(parseCopilotUiThemeProposal(plainCssReply, 'Unrelated CSS'), undefined)
}

async function main(): Promise<void> {
  assertStaticGuardrails()
  assertUnitHelpers()

  const tempRoot = mkdtempSync(path.join(tmpdir(), 'sc-phase7-'))
  const workspaceRoot = path.join(tempRoot, 'workspace')
  const registryPath = path.join(tempRoot, 'workspaces.json')
  const pluginsHomeDir = path.join(tempRoot, 'plugins-home')
  mkdirSync(workspaceRoot, { recursive: true })
  mkdirSync(pluginsHomeDir, { recursive: true })

  // Mock loopback LLM endpoint for /api/copilot/ping verification
  const mockPort = await getFreePort()
  const mockHttp = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ ok: true }))
  })
  await new Promise<void>((resolve) => mockHttp.listen(mockPort, '127.0.0.1', resolve))

  let serverProc: Bun.Subprocess<'ignore', 'pipe', 'pipe'> | null = null
  let ws: WsRecorder | null = null

  try {
    const port = await getFreePort()
    const started = await startTestServer({ port, workspaceRoot, registryPath, pluginsHomeDir })
    serverProc = started.proc
    const { baseUrl, wsUrl } = started

    // 1. Passive GET /api/ui-theme returns empty without creating .canvas/ui-theme.css
    const initialRes = await requestJson<{ exists: boolean; css: string; path: string; updatedAt: number | null }>(
      baseUrl,
      '/api/ui-theme',
    )
    assert.equal(initialRes.status, 200)
    assert.equal(initialRes.data.exists, false)
    assert.equal(initialRes.data.css, '')
    assert.equal(initialRes.data.path, '.canvas/ui-theme.css')
    assert.equal(
      existsSync(path.join(workspaceRoot, '.canvas', 'ui-theme.css')),
      false,
      'GET /api/ui-theme must NOT create .canvas/ui-theme.css',
    )

    // 2. WebSocket join receives initial ui-theme:updated
    ws = await connectWs(wsUrl)
    await ws.waitFor((m) => m.type === 'ui-theme:updated' && m.exists === false && m.css === '')

    // 3. POST /api/ui-theme writes file + broadcasts WS
    const firstCss = ':root { --ui-accent: #0f766e; }\n[data-slot="brand-logo"] { display: none; }\n'
    const postRes = await requestJson<{ ok: boolean; exists: boolean; css: string }>(baseUrl, '/api/ui-theme', {
      method: 'POST',
      body: JSON.stringify({ css: firstCss }),
    })
    assert.equal(postRes.status, 200)
    assert.equal(postRes.data.ok, true)
    assert.equal(postRes.data.exists, true)
    assert.equal(postRes.data.css, firstCss)
    const themeFile = path.join(workspaceRoot, '.canvas', 'ui-theme.css')
    assert.equal(readFileSync(themeFile, 'utf8'), firstCss)
    await ws.waitFor((m) => m.type === 'ui-theme:updated' && m.exists === true && m.css === firstCss)

    // 4. External writeFileSync to .canvas/ui-theme.css triggers watcher WS broadcast
    const externalCss = ':root { --ui-rail-width: 34px; --ui-radius: 10px; }\n'
    writeFileSync(themeFile, externalCss, 'utf8')
    await ws.waitFor((m) => m.type === 'ui-theme:updated' && m.exists === true && m.css === externalCss)

    // 5. DELETE /api/ui-theme deletes file + broadcasts empty ui-theme:updated
    const delRes = await requestJson<{ ok: boolean; exists: boolean; css: string }>(baseUrl, '/api/ui-theme', {
      method: 'DELETE',
    })
    assert.equal(delRes.status, 200)
    assert.equal(delRes.data.ok, true)
    assert.equal(delRes.data.exists, false)
    assert.equal(delRes.data.css, '')
    assert.equal(existsSync(themeFile), false, 'DELETE /api/ui-theme must delete .canvas/ui-theme.css')
    await ws.waitFor((m) => m.type === 'ui-theme:updated' && m.exists === false && m.css === '')

    // 6. POST /api/copilot/ping against loopback mock server
    const pingRes = await requestJson<{ ok: boolean; reachable: boolean; latencyMs: number; status?: number }>(
      baseUrl,
      '/api/copilot/ping',
      {
        method: 'POST',
        body: JSON.stringify({ url: `http://127.0.0.1:${mockPort}/api/chat` }),
      },
    )
    assert.equal(pingRes.status, 200)
    assert.equal(pingRes.data.ok, true)
    assert.equal(pingRes.data.reachable, true)
    assert.equal(typeof pingRes.data.latencyMs, 'number')
    assert.ok(pingRes.data.latencyMs >= 1)

    console.log('\n=== Phase 7 Verification Passed ===')
    console.log(
      `- Static guardrails: OK (10 slots, 10 --ui-* vars, reduced transparency, body portals, 5-tab Settings)`,
    )
    console.log(`- Live HTTP + WS + fs.watch roundtrip: OK`)
    console.log(`- Copilot ping latency: ${pingRes.data.latencyMs}ms (reachable=${String(pingRes.data.reachable)})`)
  } finally {
    if (ws) await ws.close().catch(() => {})
    if (serverProc) {
      serverProc.kill('SIGTERM')
      await serverProc.exited.catch(() => {})
    }
    await new Promise<void>((resolve) => mockHttp.close(() => resolve()))
    if (existsSync(tempRoot)) {
      rmSync(tempRoot, { recursive: true, force: true })
    }
  }
}

main().catch((err: unknown) => {
  console.error('verify-phase7 failed:', err)
  process.exit(1)
})
