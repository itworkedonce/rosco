import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { build as esbuild } from 'esbuild'
import express from 'express'
import { nanoid } from 'nanoid'
import { WebSocket, WebSocketServer } from 'ws'
import { flushBinaryToDisk, suggestTokenHints, toTokenDeltaSummary } from '../packages/design-engine/src/index.ts'
import type {
  BatchPatchOperation,
  ComputedBoundsResult,
  DomPatchOp,
  DoopRuntimeInfo,
} from '../packages/local-contracts/src/index.ts'
import { withWireComponents } from '../shared/components.ts'
import { FRAME_COMMENT_SELECTOR } from '../shared/comments.ts'
import { tokensCss, tokensMarkdown, tokensTailwind } from '../shared/designTokens.ts'
import { parseGuide } from '../shared/guides.ts'
import { normalizePageBackground } from '../shared/pageBackground.ts'
import { canvasPages, pageFrames } from '../shared/pages.ts'
import { clientMessageSchema } from '../shared/roomSchemas.ts'
import {
  colorFor,
  type Actor,
  type ClientMessage,
  type Frame,
  type Presence,
  type ServerMessage,
} from '../shared/types.ts'
import { env } from './env.ts'
import { DEFAULT_CANVAS_ID, localStore } from './localStore.ts'
import { PluginHost, bundleWorkspaceEntryInMemory } from './pluginHost.ts'
import { SessionManager } from './sessionManager.ts'
import { UiThemeWatcher } from './uiThemeStore.ts'
import { FontStoreError, fontMimeFromFilename, fontsAssetsDir } from './fontStore.ts'
import {
  WebhookStoreError,
  createWebhook,
  deleteWebhook,
  listWebhooks,
  rotateWebhookSecret,
  testWebhook,
  updateWebhook,
} from './webhookStore.ts'

if (env.WORKSPACE_REGISTRY_PATH) {
  localStore.setRegistryPathOverride(env.WORKSPACE_REGISTRY_PATH)
}
localStore.init(env.WORKSPACE_ROOT)

const sessionManager = new SessionManager()
const pluginHost = new PluginHost(localStore.getWorkspaceRoot())
let pluginBootPromise: Promise<unknown> | null = pluginHost.reload(localStore.getWorkspaceRoot()).catch(() => [])
const uiThemeWatcher = new UiThemeWatcher((state) => {
  broadcast(DEFAULT_CANVAS_ID, {
    type: 'ui-theme:updated',
    css: state.css,
    exists: state.exists,
    updatedAt: state.updatedAt,
  })
})
uiThemeWatcher.attach(localStore.getWorkspaceRoot())

sessionManager.setCallbacks({
  onSwitchWorkspace: (targetPath) => {
    localStore.switchWorkspace(targetPath)
  },
  onExternalBranchChange: () => {
    pluginHost.invalidateGitStatusCache()
    localStore.reloadActiveWorkspaceInPlace()
  },
  onSnapshotBaseTokens: () => {
    localStore.snapshotBaseTokens()
  },
  onSessionStateChanged: (session) => {
    broadcast(DEFAULT_CANVAS_ID, { type: 'session:updated', session })
  },
})
void sessionManager.attachWorkspace(localStore.getWorkspaceRoot())

let headlessBoundsBridge: {
  workspaceRoot: string
  getComputedBounds: (
    artifactId: string,
    viewport?: { width?: number; height?: number; skipLiveRpc?: boolean; liveTimedOut?: boolean },
  ) => Promise<ComputedBoundsResult>
  close: () => Promise<void>
} | null = null

async function getHeadlessBounds(
  artifactId: string,
  viewport: { width: number; height: number; liveTimedOut: boolean },
): Promise<ComputedBoundsResult> {
  const root = localStore.getWorkspaceRoot()
  if (!headlessBoundsBridge || headlessBoundsBridge.workspaceRoot !== root) {
    if (headlessBoundsBridge) {
      await headlessBoundsBridge.close().catch(() => {})
      headlessBoundsBridge = null
    }
    const { LocalMcpBridge } = await import('../packages/local-mcp/src/bridge.ts')
    headlessBoundsBridge = new LocalMcpBridge(root)
  }
  return headlessBoundsBridge.getComputedBounds(artifactId, {
    width: viewport.width,
    height: viewport.height,
    skipLiveRpc: true,
    liveTimedOut: viewport.liveTimedOut,
  })
}

interface PendingFrameRpc {
  resolve: (value: { ok: boolean; timedOut: boolean; result?: unknown; error?: string }) => void
  timer: ReturnType<typeof setTimeout>
  remainingResponders: number
}

const pendingFrameRpcs = new Map<string, PendingFrameRpc>()

function requestLiveFrameRpc(
  frameId: string,
  method: 'computed-bounds',
  params?: { width?: number; height?: number },
  timeoutMs = 100,
): Promise<{ ok: boolean; timedOut: boolean; result?: unknown; error?: string }> {
  const targets = room(DEFAULT_CANVAS_ID).filter(
    (c) =>
      c.ws.readyState === WebSocket.OPEN && c.presence.kind === 'user' && !c.presence.clientId.startsWith('preview-'),
  )
  if (targets.length === 0) {
    return Promise.resolve({ ok: false, timedOut: false, error: 'No live browser tab connected.' })
  }

  const requestId = `rpc-${nanoid(10)}`
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      if (pendingFrameRpcs.delete(requestId)) {
        resolve({ ok: false, timedOut: true, error: `Live frame RPC timed out after ${timeoutMs}ms.` })
      }
    }, timeoutMs)
    if (typeof timer.unref === 'function') timer.unref()

    pendingFrameRpcs.set(requestId, {
      resolve,
      timer,
      remainingResponders: targets.length,
    })

    for (const target of targets) {
      send(target.ws, {
        type: 'frame:rpc-request',
        requestId,
        frameId,
        method,
        ...(params ? { params } : {}),
      })
    }
  })
}

const LOCAL_ACTOR: Actor = {
  name: 'Local Designer',
  kind: 'user',
  color: colorFor('local'),
}

interface RoomConn {
  ws: WebSocket
  canvasId: string
  presence: Presence
  pages: Set<string>
}

const conns = new Map<WebSocket, RoomConn>()

function send(ws: WebSocket, msg: ServerMessage): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(msg))
  }
}

function room(canvasId: string): RoomConn[] {
  return [...conns.values()].filter((c) => c.canvasId === canvasId)
}

function broadcast(canvasId: string, msg: ServerMessage, exceptClientId?: string): void {
  for (const conn of room(canvasId)) {
    if (exceptClientId && conn.presence.clientId === exceptClientId) continue
    send(conn.ws, msg)
  }
}

const app = express()
app.use(express.json({ limit: '25mb' }))

app.get('/healthz', (_req, res) => {
  res.json({ ok: true, workspaceId: 'default' })
})

app.get('/tokens.css', (_req, res) => {
  const css = localStore.getTokensCss()
  if (css) {
    res.type('text/css').send(css)
    return
  }
  const tokensPath = path.join(env.WORKSPACE_ROOT, 'design-system', 'tokens.css')
  if (!existsSync(tokensPath)) {
    res.type('text/css').send('')
    return
  }
  res.type('text/css').send(readFileSync(tokensPath, 'utf8'))
})

/* ---- Same-Origin Preview & Design Engine Routes ---- */

let cachedMorphdomJs: string | null = null
let cachedFrameRuntimeJs: Promise<string> | null = null

async function getFrameRuntimeJs(): Promise<string> {
  if (env.NODE_ENV === 'production' && cachedFrameRuntimeJs) {
    return cachedFrameRuntimeJs
  }
  const entry = path.join(env.WORKSPACE_ROOT, 'src', 'frame-runtime', 'main.ts')
  const buildPromise = esbuild({
    entryPoints: [entry],
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: 'es2022',
    write: false,
    legalComments: 'none',
    logLevel: 'silent',
    tsconfigRaw: { compilerOptions: { alwaysStrict: true } },
  }).then((res) => res.outputFiles[0]?.text ?? '')
  if (env.NODE_ENV === 'production') {
    cachedFrameRuntimeJs = buildPromise.catch((err: unknown) => {
      cachedFrameRuntimeJs = null
      throw err
    })
    return cachedFrameRuntimeJs
  }
  return buildPromise
}

app.get('/_preview/morphdom.js', (_req, res) => {
  if (cachedMorphdomJs === null) {
    const morphdomPath = path.join(env.WORKSPACE_ROOT, 'node_modules', 'morphdom', 'dist', 'morphdom-umd.min.js')
    if (!existsSync(morphdomPath)) {
      res.status(404).send('// morphdom not found')
      return
    }
    cachedMorphdomJs = readFileSync(morphdomPath, 'utf8')
  }
  res.type('application/javascript').set('Cache-Control', 'public, max-age=3600').send(cachedMorphdomJs)
})

app.get('/_preview/frame-runtime.js', async (_req, res) => {
  try {
    const code = await getFrameRuntimeJs()
    res.type('application/javascript').set('Cache-Control', 'no-store').send(code)
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'failed to build frame-runtime'
    res.status(500).type('text/plain').send(msg)
  }
})

app.get('/_preview/:frameId', (req, res) => {
  const html = localStore.renderPreview(req.params.frameId)
  if (html === null) {
    res.status(404).type('text/plain').send('Frame not found')
    return
  }
  res.type('text/html').set('Cache-Control', 'no-store').send(html)
})

function sendStandaloneExport(
  req: express.Request,
  res: express.Response,
  frameId: string,
  overrideHtml?: string,
): void {
  const rendered = localStore.exportStandaloneHtml(frameId, overrideHtml)
  if (rendered === null) {
    res.status(404).type('text/plain').send('Frame not found')
    return
  }
  const frame = localStore.getFrame(frameId)
  const rawName = (frame?.name || frameId).replace(/[^\w\- ]+/g, '').trim() || 'frame'
  res.type('text/html; charset=utf-8')
  res.set('Cache-Control', 'no-store')
  if (req.query.download === '1' || req.query.download === 'true') {
    res.set('Content-Disposition', `attachment; filename="${rawName}.html"`)
  }
  res.send(rendered)
}

app.get('/api/frames/:id/export.html', (req, res) => {
  sendStandaloneExport(req, res, req.params.id)
})

app.post('/api/frames/:id/export.html', (req, res) => {
  const overrideHtml = typeof req.body?.html === 'string' ? req.body.html : undefined
  sendStandaloneExport(req, res, req.params.id, overrideHtml)
})

app.get('/api/artifacts', (_req, res) => {
  res.json(localStore.listArtifacts())
})

app.get('/api/artifacts/:id', (req, res) => {
  const details = localStore.getArtifactDetails(req.params.id)
  if (!details) {
    res.status(404).json({ error: 'artifact not found' })
    return
  }
  res.json(details)
})

app.put('/api/artifacts/:id', async (req, res) => {
  const html: unknown = req.body?.html
  if (typeof html !== 'string') {
    res.status(400).json({ error: 'html must be a string' })
    return
  }
  const intent = typeof req.body?.intent === 'string' ? req.body.intent : undefined
  const artifact = await localStore.upsertArtifactHtmlAsync(req.params.id, html, intent)
  if (!artifact) {
    res.status(400).json({ error: 'invalid artifact id' })
    return
  }
  res.json({ ok: true, artifact, aiUndo: localStore.getAiUndoState() })
})

app.post('/api/artifacts/promote', async (req, res) => {
  try {
    const body = typeof req.body === 'object' && req.body !== null ? (req.body as Record<string, unknown>) : {}
    const out = await localStore.promoteArtifactsAsync({
      ...(typeof body.sourceId === 'string' ? { sourceId: body.sourceId } : {}),
      ...(typeof body.name === 'string' ? { name: body.name } : {}),
      ...(Array.isArray(body.projections)
        ? {
            projections: body.projections.filter(
              (p): p is 'web' | 'slides' | 'spec' => p === 'web' || p === 'slides' || p === 'spec',
            ),
          }
        : {}),
      ...(typeof body.data === 'object' && body.data !== null && !Array.isArray(body.data)
        ? { data: body.data as Record<string, unknown> }
        : {}),
      ...(typeof body.htmlByProjection === 'object' &&
      body.htmlByProjection !== null &&
      !Array.isArray(body.htmlByProjection)
        ? { htmlByProjection: body.htmlByProjection as Partial<Record<'web' | 'slides' | 'spec', string>> }
        : {}),
      ...(typeof body.intent === 'string' ? { intent: body.intent } : {}),
    })
    res.json(out)
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'failed to promote artifacts' })
  }
})

app.get('/api/workspace', (_req, res) => {
  res.json({
    ...localStore.getWorkspaceInfo(),
    aiUndo: localStore.getAiUndoState(),
    echoSuppressedCount: localStore.getEchoSuppressedCount(),
  })
})

app.post('/api/workspace/switch', async (req, res) => {
  const targetPath: unknown = req.body?.path
  if (typeof targetPath !== 'string' || !targetPath.trim()) {
    res.status(400).json({ error: 'path must be a non-empty directory path' })
    return
  }
  try {
    const out = localStore.switchWorkspace(targetPath)
    await localStore.flushLayoutNow()
    const plugins = await pluginHost.reload(localStore.getWorkspaceRoot())
    broadcast(DEFAULT_CANVAS_ID, { type: 'plugins:updated', config: pluginHost.getConfig(), plugins })
    res.json({
      ok: true,
      workspace: out.workspace,
      canvas: withWireComponents(out.canvas),
      aiUndo: out.aiUndo,
    })
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'failed to switch workspace' })
  }
})

app.post('/api/workspace/init', async (_req, res) => {
  const out = localStore.initializeStarter()
  await localStore.flushLayoutNow()
  const plugins = await pluginHost.reload(localStore.getWorkspaceRoot())
  broadcast(DEFAULT_CANVAS_ID, { type: 'plugins:updated', config: pluginHost.getConfig(), plugins })
  res.json({
    ok: true,
    createdFiles: out.createdFiles,
    workspace: out.workspace,
    canvas: withWireComponents(out.canvas),
    aiUndo: out.aiUndo,
  })
})

app.get('/api/undo-ai', (_req, res) => {
  res.json(localStore.getAiUndoState())
})

app.post('/api/undo-ai', async (_req, res) => {
  const result = await localStore.undoLastAiEdit()
  if (!result.ok) {
    res.status(404).json(result)
    return
  }
  res.json(result)
})

app.post('/api/redo-ai', async (_req, res) => {
  const result = await localStore.redoLastAiEdit()
  if (!result.ok) {
    res.status(404).json(result)
    return
  }
  res.json(result)
})

app.get('/api/design-rules', (_req, res) => {
  res.json(localStore.getDesignRules())
})

app.get('/api/selection', (_req, res) => {
  res.json(localStore.getSelection())
})

app.put('/api/selection', (req, res) => {
  const body = typeof req.body === 'object' && req.body !== null ? (req.body as Record<string, unknown>) : {}
  const selection = localStore.setSelection({
    frameId: body.frameId,
    frameIds: body.frameIds,
    nodes: body.nodes,
  })
  res.json(selection)
})

app.post('/api/artifacts/:id/check-tokens', (req, res) => {
  const report = localStore.checkTokens(req.params.id)
  if (!report) {
    res.status(404).json({ error: 'artifact not found' })
    return
  }
  res.json(report)
})

app.post('/api/frames/:id/patch', async (req, res) => {
  const body = req.body as (Partial<DomPatchOp> & { intent?: unknown }) | undefined
  if (!body || typeof body.nodeId !== 'string' || typeof body.action !== 'string') {
    res.status(400).json({
      ok: false,
      disposition: 'REFUSED',
      reason: 'Invalid DomPatchOp payload',
      updatedFiles: [],
    })
    return
  }
  const op: DomPatchOp = {
    nodeId: body.nodeId,
    action: body.action,
    payload: typeof body.payload === 'object' && body.payload !== null ? body.payload : {},
  }
  const intent = typeof body.intent === 'string' ? body.intent : undefined
  const result = await localStore.patchNodeAsync(req.params.id, op, intent)
  res.json(result)
})

app.get('/api/layout', (_req, res) => {
  const canvas = localStore.getCanvas(DEFAULT_CANVAS_ID)
  res.json({
    positions: localStore.getLayoutPositions(),
    frames: (canvas?.frames ?? []).map((f) => ({
      id: f.id,
      x: f.x,
      y: f.y,
      width: f.width,
      height: f.height,
    })),
  })
})

app.patch('/api/layout', async (req, res) => {
  const body = typeof req.body === 'object' && req.body !== null ? (req.body as Record<string, unknown>) : {}
  const hasPositions = typeof body.positions === 'object' && body.positions !== null && !Array.isArray(body.positions)
  const hasFrameId = typeof body.frameId === 'string' && body.frameId.trim().length > 0
  const hasX = typeof body.x === 'number' && Number.isFinite(body.x)
  const hasY = typeof body.y === 'number' && Number.isFinite(body.y)
  const hasW = typeof body.width === 'number' && Number.isFinite(body.width) && body.width > 0
  const hasH = typeof body.height === 'number' && Number.isFinite(body.height) && body.height > 0
  const hasFrameCoord = hasFrameId && (hasX || hasY || hasW || hasH)

  if (!hasPositions && !hasFrameCoord) {
    res.status(400).json({ ok: false, error: 'Provide { positions } or { frameId, x?, y?, width?, height? }.' })
    return
  }

  const out = await localStore.patchLayout({
    ...(hasPositions ? { positions: body.positions as Record<string, { x: number; y: number }> } : {}),
    ...(hasFrameCoord
      ? {
          frameId: (body.frameId as string).trim(),
          ...(hasX ? { x: body.x as number } : {}),
          ...(hasY ? { y: body.y as number } : {}),
          ...(hasW ? { width: body.width as number } : {}),
          ...(hasH ? { height: body.height as number } : {}),
        }
      : {}),
  })
  res.json({ ok: true, ...out })
})

app.post('/api/frames/:id/batch-patch', async (req, res) => {
  const body = typeof req.body === 'object' && req.body !== null ? (req.body as Record<string, unknown>) : {}
  const operations = body.operations
  const intent = typeof body.intent === 'string' ? body.intent.trim() : ''
  const rawPos = body.position
  const position =
    typeof rawPos === 'object' &&
    rawPos !== null &&
    !Array.isArray(rawPos) &&
    typeof (rawPos as Record<string, unknown>).x === 'number' &&
    Number.isFinite((rawPos as Record<string, unknown>).x) &&
    typeof (rawPos as Record<string, unknown>).y === 'number' &&
    Number.isFinite((rawPos as Record<string, unknown>).y)
      ? { x: (rawPos as Record<string, number>).x!, y: (rawPos as Record<string, number>).y! }
      : undefined
  if (!Array.isArray(operations) || operations.length === 0) {
    res.status(400).json({
      ok: false,
      disposition: 'REFUSED',
      appliedCount: 0,
      failedIndex: 0,
      reason: 'batch-patch requires a non-empty operations array.',
      updatedFiles: [],
    })
    return
  }
  const typedOps = operations as BatchPatchOperation[]
  const explicitArtifactId = req.params.id !== '_' && body.explicitArtifactId !== false
  const result = await localStore.batchPatchAsync(req.params.id, typedOps, intent, {
    ...(position ? { position } : {}),
    explicitArtifactId,
  })
  const canvas = localStore.getCanvas(DEFAULT_CANVAS_ID)
  const activeTokens = canvas?.tokens ?? []
  const hints = typedOps.flatMap((op) => {
    const list = []
    if (op.styles) list.push(...suggestTokenHints(op.styles, activeTokens))
    if (typeof op.html === 'string') list.push(...suggestTokenHints(op.html, activeTokens))
    return list
  })
  const tokenDelta = toTokenDeltaSummary(localStore.getTokenDiff())
  res.json({
    ...result,
    diagnostics: {
      ...(hints.length > 0 ? { tokenHints: hints.slice(0, 5) } : {}),
      tokenDelta,
    },
  })
})

function extractClientId(body: unknown): string | undefined {
  if (typeof body !== 'object' || body === null) return undefined
  const rec = body as Record<string, unknown>
  if (typeof rec.clientId === 'string' && rec.clientId.trim()) return rec.clientId.trim()
  const actor = rec.actor
  if (typeof actor === 'object' && actor !== null) {
    const cid = (actor as Record<string, unknown>).clientId
    if (typeof cid === 'string' && cid.trim()) return cid.trim()
  }
  return undefined
}

app.post('/api/frames/:id/ui-edit', async (req, res) => {
  const body = typeof req.body === 'object' && req.body !== null ? (req.body as Record<string, unknown>) : {}
  const clientId = extractClientId(body)
  const out = await localStore.uiEditFrame(req.params.id, {
    ...(typeof body.name === 'string' ? { name: body.name } : {}),
    ...(typeof body.x === 'number' ? { x: body.x } : {}),
    ...(typeof body.y === 'number' ? { y: body.y } : {}),
    ...(typeof body.width === 'number' ? { width: body.width } : {}),
    ...(typeof body.height === 'number' ? { height: body.height } : {}),
    ...(typeof body.html === 'string' ? { html: body.html } : {}),
    ...(body.baseHash === null || typeof body.baseHash === 'string' ? { baseHash: body.baseHash } : {}),
    ...(typeof body.flush === 'boolean' ? { flush: body.flush } : {}),
    ...(clientId ? { clientId } : {}),
  })
  if (!out.frame) {
    res.status(404).json({ ok: false, error: out.error ?? 'frame not found' })
    return
  }
  res.json(out)
})

app.post('/api/frames/:id/computed-bounds', async (req, res) => {
  const body = typeof req.body === 'object' && req.body !== null ? (req.body as Record<string, unknown>) : {}
  const width = typeof body.width === 'number' && Number.isFinite(body.width) ? Math.round(body.width) : 1280
  const height = typeof body.height === 'number' && Number.isFinite(body.height) ? Math.round(body.height) : 800
  const timeoutMs =
    typeof body.timeoutMs === 'number' && Number.isFinite(body.timeoutMs) ? Math.max(10, body.timeoutMs) : 100
  const allowHeadlessFallback = body.allowHeadlessFallback !== false

  const frame = localStore.getFrame(req.params.id)
  const details = localStore.getArtifactDetails(req.params.id)
  if (!frame && !details) {
    res.status(404).json({ ok: false, error: `Artifact "${req.params.id}" not found.` })
    return
  }

  const rpc = await requestLiveFrameRpc(req.params.id, 'computed-bounds', { width, height }, timeoutMs)
  if (rpc.ok && typeof rpc.result === 'object' && rpc.result !== null) {
    const live = rpc.result as Partial<ComputedBoundsResult>
    res.json({
      artifactId: req.params.id,
      source: 'live-iframe',
      viewport: live.viewport ?? { width, height },
      horizontalOverflow: Boolean(live.horizontalOverflow),
      nodes: Array.isArray(live.nodes) ? live.nodes : [],
      issues: Array.isArray(live.issues) ? live.issues : [],
    })
    return
  }

  if (!allowHeadlessFallback) {
    res.json({
      ok: false,
      artifactId: req.params.id,
      source: 'live-iframe',
      liveTimedOut: rpc.timedOut,
      error: rpc.error ?? 'No live iframe response.',
    })
    return
  }

  try {
    const fallback = await getHeadlessBounds(req.params.id, {
      width,
      height,
      liveTimedOut: rpc.timedOut,
    })
    res.json(fallback)
  } catch (err) {
    res.status(500).json({
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to compute bounds.',
    })
  }
})

/* ---- Ambient Token Awareness, Overrides, Missing Token Resolver & Gardening ---- */

app.get('/api/tokens/diff', (_req, res) => {
  res.json(localStore.getTokenDiff())
})

app.get('/api/tokens/usage', (_req, res) => {
  res.json({ usage: localStore.getTokenUsageMap() })
})

app.get('/api/dom-trees', (_req, res) => {
  res.json({ domTree: localStore.getDomTrees() })
})

app.put('/api/tokens/session-override', (req, res) => {
  const css = typeof req.body?.css === 'string' ? req.body.css : ''
  res.json(localStore.setSessionOverrideCss(css))
})

app.get('/api/tokens/missing', (_req, res) => {
  res.json({ missing: localStore.findMissingTokens() })
})

app.post('/api/tokens/resolve-missing', async (req, res) => {
  const rawReplacements = req.body?.replacements
  if (typeof rawReplacements !== 'object' || rawReplacements === null || Array.isArray(rawReplacements)) {
    res.status(400).json({ ok: false, error: 'replacements must be a string-to-string map.' })
    return
  }
  const replacements: Record<string, string> = {}
  for (const [k, v] of Object.entries(rawReplacements as Record<string, unknown>)) {
    if (typeof v === 'string' && k.trim() && v.trim()) {
      replacements[k.trim()] = v.trim()
    }
  }
  const intent = typeof req.body?.intent === 'string' ? req.body.intent : 'Resolve missing design tokens'
  const out = await localStore.resolveMissingTokensBulk(replacements, intent)
  res.json(out)
})

app.get('/api/tokens/garden', (_req, res) => {
  res.json(localStore.gardenTokens())
})

/* ---- Parallel Git Sessions & Live Encrypted Yjs Sessions ---- */

app.get('/api/sessions', (_req, res) => {
  res.json(sessionManager.getState())
})

app.post('/api/sessions/parallel', async (req, res) => {
  const name = typeof req.body?.name === 'string' ? req.body.name : ''
  if (!name.trim()) {
    res.status(400).json({ ok: false, error: 'name must be a non-empty branch/session name.' })
    return
  }
  try {
    const session = await sessionManager.createParallelSession({
      name,
      useWorktree: req.body?.useWorktree === true,
      ...(typeof req.body?.worktreePath === 'string' ? { worktreePath: req.body.worktreePath } : {}),
      ...(typeof req.body?.baseRef === 'string' ? { baseRef: req.body.baseRef } : {}),
    })
    if (req.body?.useWorktree !== true) {
      localStore.reloadActiveWorkspaceInPlace()
    }
    pluginHost.invalidateGitStatusCache()
    res.json({ ok: true, session })
  } catch (err) {
    res
      .status(400)
      .json({ ok: false, error: err instanceof Error ? err.message : 'Failed to create parallel session.' })
  }
})

app.post('/api/sessions/checkpoint', async (req, res) => {
  try {
    const message = typeof req.body?.message === 'string' ? req.body.message : undefined
    const checkpoint = await sessionManager.enqueueCheckpoint(message)
    pluginHost.invalidateGitStatusCache()
    res.json({ ok: true, checkpoint, session: sessionManager.getState() })
  } catch (err) {
    res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Checkpoint commit failed.' })
  }
})

app.post('/api/sessions/live', (req, res) => {
  const roomId = typeof req.body?.roomId === 'string' ? req.body.roomId : undefined
  const created = sessionManager.createLiveSession(roomId)
  res.json({ ok: true, ...created })
})

app.post('/api/sessions/switch', async (req, res) => {
  try {
    const session = await sessionManager.switchSession({
      ...(typeof req.body?.branch === 'string' ? { branch: req.body.branch } : {}),
      ...(typeof req.body?.worktreePath === 'string' ? { worktreePath: req.body.worktreePath } : {}),
      ...(req.body?.roomId === null || typeof req.body?.roomId === 'string'
        ? { roomId: req.body.roomId as string | null }
        : {}),
    })
    if (typeof req.body?.branch === 'string' && !req.body?.worktreePath) {
      localStore.reloadActiveWorkspaceInPlace()
    }
    pluginHost.invalidateGitStatusCache()
    res.json({ ok: true, session })
  } catch (err) {
    res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Failed to switch session.' })
  }
})

app.get('/api/sessions/diff', async (_req, res) => {
  res.json(await sessionManager.getDiffSummary())
})

app.post('/api/sessions/push', async (_req, res) => {
  try {
    const out = await sessionManager.pushCurrentBranch()
    pluginHost.invalidateGitStatusCache()
    res.json(out)
  } catch (err) {
    res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Git push failed.' })
  }
})

/* ---- Single-File In-Memory Runtime Plugin Host ---- */

app.get('/api/plugins', async (_req, res) => {
  if (pluginBootPromise) {
    await pluginBootPromise
    pluginBootPromise = null
  }
  res.json({ config: pluginHost.getConfig(), plugins: pluginHost.list() })
})

app.post('/api/plugins/reload', async (_req, res) => {
  pluginBootPromise = null
  const plugins = await pluginHost.reload(localStore.getWorkspaceRoot())
  const config = pluginHost.getConfig()
  broadcast(DEFAULT_CANVAS_ID, { type: 'plugins:updated', config, plugins })
  res.json({ ok: true, config, plugins })
})

app.post('/api/plugins/toggle', async (req, res) => {
  if (pluginBootPromise) {
    await pluginBootPromise
    pluginBootPromise = null
  }
  const id = typeof req.body?.id === 'string' ? req.body.id : ''
  const enabled = req.body?.enabled
  if (!id.trim() || typeof enabled !== 'boolean') {
    res.status(400).json({ ok: false, error: 'Provide { id: string, enabled: boolean }.' })
    return
  }
  try {
    const out = await pluginHost.togglePlugin(id, enabled)
    broadcast(DEFAULT_CANVAS_ID, { type: 'plugins:updated', config: out.config, plugins: out.plugins })
    res.json({ ok: true, ...out })
  } catch (err) {
    res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Failed to toggle plugin.' })
  }
})

app.get('/api/plugins/contract', (_req, res) => {
  res.json({
    version: '1.0',
    contract: pluginHost.getContractText(localStore.getWorkspaceRoot()),
  })
})

app.get('/api/plugins/workspace-files', async (_req, res) => {
  if (pluginBootPromise) {
    await pluginBootPromise
    pluginBootPromise = null
  }
  const out = await pluginHost.listWorkspaceFiles()
  res.json(out)
})

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1'])

app.post('/api/plugins/fetch', async (req, res) => {
  const rawUrl = typeof req.body?.url === 'string' ? req.body.url.trim() : ''
  if (!rawUrl) {
    res.status(400).json({ ok: false, error: 'url must be a non-empty string.' })
    return
  }
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    res.status(400).json({ ok: false, error: 'Invalid URL.' })
    return
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    res.status(403).json({ ok: false, error: 'Only http:// and https:// loopback URLs are permitted.' })
    return
  }
  const host = parsed.hostname.toLowerCase()
  if (!LOOPBACK_HOSTS.has(host)) {
    res.status(403).json({ ok: false, error: `Host "${parsed.hostname}" is forbidden; loopback hosts only.` })
    return
  }
  const method = typeof req.body?.method === 'string' ? req.body.method.toUpperCase() : 'GET'
  const headers: Record<string, string> = {}
  if (typeof req.body?.headers === 'object' && req.body.headers !== null) {
    for (const [k, v] of Object.entries(req.body.headers as Record<string, unknown>)) {
      if (typeof v === 'string') headers[k] = v
    }
  }
  const bodyText = typeof req.body?.body === 'string' ? req.body.body : undefined
  try {
    const upstream = await fetch(parsed.toString(), {
      method,
      headers,
      ...(bodyText !== undefined && method !== 'GET' && method !== 'HEAD' ? { body: bodyText } : {}),
      signal: AbortSignal.timeout(5000),
    })
    const text = await upstream.text()
    res.json({
      ok: upstream.ok,
      status: upstream.status,
      contentType: upstream.headers.get('content-type') ?? 'text/plain',
      body: text,
    })
  } catch (err) {
    res.status(502).json({ ok: false, error: err instanceof Error ? err.message : 'Loopback fetch failed.' })
  }
})

app.post('/api/plugins/bundle', async (req, res) => {
  const entryPath = typeof req.body?.entryPath === 'string' ? req.body.entryPath : ''
  const result = await bundleWorkspaceEntryInMemory(localStore.getWorkspaceRoot(), entryPath)
  if (!result.ok) {
    res.status(400).json({ ok: false, error: result.error, diagnostics: result.diagnostics })
    return
  }
  res.json({ ok: true, code: result.code })
})

app.put('/api/plugins/:id', async (req, res) => {
  if (pluginBootPromise) {
    await pluginBootPromise
    pluginBootPromise = null
  }
  const code = req.body?.code
  if (typeof code !== 'string') {
    res.status(400).json({ ok: false, error: 'code must be a string.', diagnostics: [] })
    return
  }
  const enable = typeof req.body?.enable === 'boolean' ? req.body.enable : undefined
  try {
    const out = await pluginHost.writePlugin(req.params.id, code, enable)
    if (!out.ok) {
      res.status(400).json({
        ok: false,
        error: out.error ?? 'Plugin compilation failed.',
        diagnostics: out.diagnostics ?? [],
      })
      return
    }
    broadcast(DEFAULT_CANVAS_ID, { type: 'plugins:updated', config: out.config, plugins: out.plugins })
    res.json({ ok: true, plugin: out.plugin, config: out.config, plugins: out.plugins })
  } catch (err) {
    res.status(400).json({
      ok: false,
      error: err instanceof Error ? err.message : 'Invalid plugin request.',
      diagnostics: [],
    })
  }
})

app.get('/api/plugins/:id/bundle.js', async (req, res) => {
  if (pluginBootPromise) {
    await pluginBootPromise
    pluginBootPromise = null
  }
  const record = pluginHost.get(req.params.id)
  if (!record) {
    res.status(404).type('application/javascript').send(`// Plugin "${req.params.id}" not found`)
    return
  }
  if (!record.bundleJs) {
    res
      .status(500)
      .type('application/javascript')
      .send(`throw new Error(${JSON.stringify(record.summary.error ?? 'Plugin failed to compile')});`)
    return
  }
  res.type('application/javascript').set('Cache-Control', 'no-store').send(record.bundleJs)
})

app.get('/api/plugins/:id/source', async (req, res) => {
  if (pluginBootPromise) {
    await pluginBootPromise
    pluginBootPromise = null
  }
  const record = pluginHost.get(req.params.id)
  if (!record) {
    res.status(404).json({ error: `Plugin "${req.params.id}" not found` })
    return
  }
  res.json({
    id: record.summary.id,
    name: record.summary.name,
    sourcePath: record.summary.sourcePath,
    source: record.source,
    contract: pluginHost.getContractText(),
    contractVersion: record.summary.contractVersion,
    ok: record.summary.ok,
    ...(record.summary.error ? { error: record.summary.error } : {}),
  })
})

app.get('/api/me', (_req, res) => {
  res.json({
    id: 'local',
    name: 'Local Designer',
    email: 'local@localhost',
    admin: false,
    plan: 'free',
    billing: false,
  })
})

app.get('/api/locale-config', (_req, res) => {
  res.json({ locale: 'en', defaultLocale: 'en', messages: {} })
})

/* ---- Canvases ---- */

app.get('/api/canvases', (_req, res) => {
  res.json(localStore.listCanvases())
})

app.post('/api/canvases', (req, res) => {
  const name = typeof req.body?.name === 'string' ? req.body.name : 'Untitled canvas'
  const created = localStore.createCanvas(name)
  res.json(withWireComponents(created))
})

app.get('/api/canvases/:id', (req, res) => {
  const canvas = localStore.getCanvas(req.params.id)
  if (!canvas) {
    res.status(404).json({ error: 'not found' })
    return
  }
  res.json({ ...withWireComponents(canvas), role: 'edit' })
})

app.patch('/api/canvases/:id', (req, res) => {
  const name = typeof req.body?.name === 'string' ? req.body.name.trim() : ''
  const canvas = localStore.renameCanvas(req.params.id, name)
  if (!canvas) {
    res.status(404).json({ error: 'not found' })
    return
  }
  if (name) {
    broadcast(canvas.id, { type: 'canvas:renamed', name: canvas.name, actor: LOCAL_ACTOR })
  }
  res.json({ ok: true })
})

app.post('/api/canvases/:id/duplicate', (req, res) => {
  const copy = localStore.duplicateCanvas(req.params.id)
  if (!copy) {
    res.status(404).json({ error: 'not found' })
    return
  }
  res.json(withWireComponents(copy))
})

app.delete('/api/canvases/:id', (req, res) => {
  const deleted = localStore.deleteCanvas(req.params.id)
  if (!deleted) {
    res.status(404).json({ error: 'not found' })
    return
  }
  broadcast(req.params.id, { type: 'canvas:deleted' })
  res.json({ ok: true })
})

/* ---- Frames ---- */

app.post('/api/canvases/:id/frames', (req, res) => {
  const frame = localStore.createFrame(req.params.id, req.body ?? {}, LOCAL_ACTOR.name)
  if (!frame) {
    res.status(404).json({ error: 'canvas not found' })
    return
  }
  broadcast(frame.canvasId, { type: 'frame:created', frame, actor: LOCAL_ACTOR })
  res.json(frame)
})

app.patch('/api/frames/:id', (req, res) => {
  const clientId = extractClientId(req.body)
  const frame = localStore.updateFrame(req.params.id, req.body ?? {}, LOCAL_ACTOR.name)
  if (!frame) {
    res.status(404).json({ error: 'frame not found' })
    return
  }
  const actor = clientId ? { ...LOCAL_ACTOR, clientId } : LOCAL_ACTOR
  broadcast(frame.canvasId, { type: 'frame:updated', frame, actor }, clientId)
  res.json(frame)
})

app.delete('/api/frames/:id', (req, res) => {
  const removed = localStore.deleteFrame(req.params.id)
  if (!removed) {
    res.status(404).json({ error: 'frame not found' })
    return
  }
  broadcast(removed.canvasId, { type: 'frame:deleted', frameId: req.params.id, actor: LOCAL_ACTOR })
  res.json({ ok: true })
})

/* ---- Pages & Guides & Stack ---- */

app.put('/api/canvases/:id/pages', (req, res) => {
  const canvas = localStore.getCanvas(req.params.id)
  if (!canvas) {
    res.status(404).json({ error: 'canvas not found' })
    return
  }
  const pages = req.body?.pages
  if (!Array.isArray(pages) || !pages.length) {
    res.status(400).json({ error: 'pages must be a non-empty array' })
    return
  }
  const saved = localStore.setPages(canvas.id, pages)
  if (!saved) {
    res.status(404).json({ error: 'canvas not found' })
    return
  }
  broadcast(canvas.id, { type: 'canvas:pages', pages: saved.pages, actor: LOCAL_ACTOR })
  for (const guide of saved.dropped) {
    broadcast(canvas.id, { type: 'guide', id: guide.id, guide: null, actor: LOCAL_ACTOR })
  }
  res.json(saved.pages)
})

app.put('/api/canvases/:id/pages/:pageId/flow-start', (req, res) => {
  const frameId: unknown = req.body?.frameId
  if (frameId !== null && typeof frameId !== 'string') {
    res.status(400).json({ error: 'frameId must be a string or null' })
    return
  }
  const pages = localStore.setFlowStart(req.params.id, req.params.pageId, frameId)
  if (!pages) {
    res.status(404).json({ error: 'canvas or page not found' })
    return
  }
  broadcast(req.params.id, { type: 'canvas:pages', pages, actor: LOCAL_ACTOR })
  res.json(pages)
})

app.put('/api/canvases/:id/pages/:pageId/background', (req, res) => {
  const color: unknown = req.body?.color
  const normalized = color === null ? null : normalizePageBackground(color)
  if (color !== null && !normalized) {
    res.status(400).json({ error: 'color must be a hex colour or null' })
    return
  }
  const pages = localStore.setPageBackground(req.params.id, req.params.pageId, normalized)
  if (!pages) {
    res.status(404).json({ error: 'canvas or page not found' })
    return
  }
  broadcast(req.params.id, { type: 'canvas:pages', pages, actor: LOCAL_ACTOR })
  res.json(pages)
})

app.post('/api/canvases/:id/pages/:pageId/duplicate', (req, res) => {
  const copy = localStore.duplicatePage(req.params.id, req.params.pageId)
  if (!copy) {
    res.status(404).json({ error: 'canvas or page not found' })
    return
  }
  broadcast(req.params.id, { type: 'canvas:pages', pages: copy.pages, actor: LOCAL_ACTOR })
  for (const guide of copy.guides) {
    broadcast(req.params.id, { type: 'guide', id: guide.id, guide, actor: LOCAL_ACTOR })
  }
  for (const frame of copy.frames) {
    broadcast(req.params.id, { type: 'frame:created', frame, actor: LOCAL_ACTOR })
  }
  res.json({ page: copy.page, pages: copy.pages, frames: copy.frames })
})

app.put('/api/canvases/:id/guides/:guideId', (req, res) => {
  const canvas = localStore.getCanvas(req.params.id)
  if (!canvas) {
    res.status(404).json({ error: 'canvas not found' })
    return
  }
  const guide = parseGuide(
    req.params.guideId,
    req.body,
    canvasPages(canvas).map((p) => p.id),
  )
  if (typeof guide === 'string') {
    res.status(400).json({ error: guide })
    return
  }
  const saved = localStore.putGuide(canvas.id, guide)
  if (!saved) {
    res.status(404).json({ error: 'canvas not found' })
    return
  }
  broadcast(canvas.id, { type: 'guide', id: saved.id, guide: saved, actor: LOCAL_ACTOR })
  res.json(saved)
})

app.delete('/api/canvases/:id/guides/:guideId', (req, res) => {
  if (localStore.deleteGuide(req.params.id, req.params.guideId)) {
    broadcast(req.params.id, { type: 'guide', id: req.params.guideId, guide: null, actor: LOCAL_ACTOR })
  }
  res.json({ ok: true })
})

app.put('/api/canvases/:id/stack', (req, res) => {
  const writes: unknown = req.body?.frames
  if (
    !Array.isArray(writes) ||
    !writes.length ||
    !writes.every(
      (w): w is { id: string; z: number } =>
        typeof w === 'object' && w !== null && typeof w.id === 'string' && Number.isFinite(w.z),
    )
  ) {
    res.status(400).json({ error: 'frames must be a list of { id, z }' })
    return
  }
  const updated = localStore.restackFrames(req.params.id, writes)
  if (!updated) {
    res.status(404).json({ error: 'canvas or frame not found' })
    return
  }
  for (const frame of updated) {
    broadcast(req.params.id, { type: 'frame:updated', frame, actor: LOCAL_ACTOR })
  }
  res.json(updated)
})

/* ---- Design Tokens ---- */

app.get('/api/canvases/:id/tokens', (req, res) => {
  const canvas = localStore.getCanvas(req.params.id)
  if (!canvas) {
    res.status(404).json({ error: 'canvas not found' })
    return
  }
  const tokens = canvas.tokens ?? []
  const themes = canvas.tokenThemes ?? []
  switch (req.query.format) {
    case 'css':
      res.type('text/css').send(tokensCss(tokens, themes))
      return
    case 'tailwind':
      res.type('text/css').send(tokensTailwind(tokens, themes))
      return
    case 'md':
      res.type('text/markdown').send(tokensMarkdown(tokens, themes))
      return
    default:
      res.json(tokens)
  }
})

app.post('/api/canvases/:id/tokens', async (req, res) => {
  const inputs = Array.isArray(req.body?.tokens) ? req.body.tokens : [req.body]
  const intent = typeof req.body?.intent === 'string' ? req.body.intent : undefined
  const out = await localStore.createTokensAsync(req.params.id, inputs, intent)
  if (!out) {
    res.status(404).json({ error: 'canvas not found' })
    return
  }
  const canvas = localStore.getCanvas(req.params.id)
  broadcast(req.params.id, {
    type: 'tokens',
    tokens: out.tokens,
    themes: canvas?.tokenThemes ?? [],
    actor: LOCAL_ACTOR,
  })
  res.json(out)
})

app.post('/api/canvases/:id/tokens/ui-edit', async (req, res) => {
  const body = typeof req.body === 'object' && req.body !== null ? (req.body as Record<string, unknown>) : {}
  if (typeof body.name !== 'string' || typeof body.value !== 'string') {
    res.status(400).json({ ok: false, error: 'name and value must be strings.' })
    return
  }
  const clientId = extractClientId(body)
  const out = await localStore.uiEditToken(req.params.id, {
    name: body.name,
    value: body.value,
    ...(typeof body.theme === 'string' ? { theme: body.theme } : {}),
    ...(body.baseHash === null || typeof body.baseHash === 'string' ? { baseHash: body.baseHash } : {}),
    ...(typeof body.flush === 'boolean' ? { flush: body.flush } : {}),
    ...(clientId ? { clientId } : {}),
  })
  if (!out.tokens && out.error === 'canvas not found') {
    res.status(404).json(out)
    return
  }
  res.json(out)
})

app.put('/api/canvases/:id/tokens/:name', async (req, res) => {
  const intent = typeof req.body?.intent === 'string' ? req.body.intent : undefined
  const out = await localStore.setTokenAsync(req.params.id, req.params.name, req.body ?? {}, intent)
  if (!out) {
    res.status(404).json({ error: 'canvas not found' })
    return
  }
  if (out.result.result === 'error') {
    res.status(400).json({ error: out.result.message })
    return
  }
  const canvas = localStore.getCanvas(req.params.id)
  broadcast(req.params.id, {
    type: 'tokens',
    tokens: out.tokens,
    themes: canvas?.tokenThemes ?? [],
    actor: LOCAL_ACTOR,
  })
  res.json(out)
})

app.delete('/api/canvases/:id/tokens/:name', async (req, res) => {
  const intent =
    typeof req.body?.intent === 'string'
      ? req.body.intent
      : typeof req.query.intent === 'string'
        ? req.query.intent
        : undefined
  const out = await localStore.deleteTokenAsync(req.params.id, req.params.name, intent)
  if (!out) {
    res.status(404).json({ error: 'canvas not found' })
    return
  }
  if (!out.ok) {
    res.status(400).json({ error: out.message ?? 'Failed to delete token', tokens: out.tokens })
    return
  }
  const canvas = localStore.getCanvas(req.params.id)
  broadcast(req.params.id, {
    type: 'tokens',
    tokens: out.tokens,
    themes: canvas?.tokenThemes ?? [],
    actor: LOCAL_ACTOR,
  })
  res.json({ ok: true, tokens: out.tokens })
})

app.put('/api/canvases/:id/token-themes', (req, res) => {
  const themes = Array.isArray(req.body?.themes) ? req.body.themes : []
  const renames = Array.isArray(req.body?.renames) ? req.body.renames : []
  const out = localStore.setTokenThemes(req.params.id, themes, renames)
  if (!out) {
    res.status(404).json({ error: 'canvas not found' })
    return
  }
  broadcast(req.params.id, {
    type: 'tokens',
    tokens: out.tokens,
    themes: out.themes,
    actor: LOCAL_ACTOR,
  })
  res.json(out)
})

/* ---- Assets ---- */

app.post('/api/canvases/:id/assets', express.raw({ type: '*/*', limit: '100mb' }), (req, res) => {
  const canvas = localStore.getCanvas(req.params.id)
  if (!canvas) {
    res.status(404).json({ error: 'canvas not found' })
    return
  }
  const bytes = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0)
  const mime =
    typeof req.headers['content-type'] === 'string' ? req.headers['content-type'] : 'application/octet-stream'
  const asset = localStore.saveAsset(bytes, mime)
  const host = req.get('host') ?? `${env.HOST}:${env.PORT}`
  res.json({
    url: `${req.protocol}://${host}/a/${asset.id}`,
    mime: asset.mime,
    size: asset.size,
  })
})

function applyCrossOriginAssetHeaders(res: express.Response): void {
  res.set('Access-Control-Allow-Origin', '*')
  res.set('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS')
  res.set('Access-Control-Allow-Headers', '*')
  res.set('Cross-Origin-Resource-Policy', 'cross-origin')
}

app.options('/a/:id', (_req, res) => {
  applyCrossOriginAssetHeaders(res)
  res.sendStatus(204)
})

app.get('/a/:id', (req, res) => {
  const asset = localStore.getAsset(req.params.id)
  if (!asset) {
    res.status(404).end()
    return
  }
  res.set('Content-Type', asset.mime)
  res.set('Cache-Control', 'public, max-age=31536000, immutable')
  applyCrossOriginAssetHeaders(res)
  res.send(asset.bytes)
})

/* ---- Local File-Backed Components (design-system/components/*.html) ---- */

app.get('/api/canvases/:id/components', (req, res) => {
  res.json(localStore.listComponents(req.params.id))
})

app.get('/api/canvases/:id/components/:componentId/preview', (req, res) => {
  const preview = localStore.getComponentPreview(req.params.id, req.params.componentId)
  if (!preview) {
    res.status(404).json({ error: 'component not found' })
    return
  }
  res.json(preview)
})

app.post('/api/canvases/:id/components', async (req, res) => {
  const name = typeof req.body?.name === 'string' ? req.body.name.trim() : ''
  const frameId = typeof req.body?.frameId === 'string' ? req.body.frameId.trim() : ''
  const element = typeof req.body?.element === 'string' ? req.body.element.trim() : ''
  const description = typeof req.body?.description === 'string' ? req.body.description : undefined
  if (!name || !frameId || !element) {
    res.status(400).json({ error: 'name, frameId, and element are required.' })
    return
  }
  try {
    const out = await localStore.createComponentAsync(req.params.id, {
      name,
      frameId,
      element,
      ...(description !== undefined ? { description } : {}),
    })
    res.json(out)
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to create component.' })
  }
})

app.patch('/api/canvases/:id/components/:componentId', async (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>
  try {
    const out = await localStore.updateComponentAsync(req.params.id, req.params.componentId, {
      ...(typeof body.name === 'string' ? { name: body.name } : {}),
      ...(typeof body.description === 'string' ? { description: body.description } : {}),
      ...(Array.isArray(body.props) ? { props: body.props } : {}),
    })
    if (!out) {
      res.status(404).json({ error: 'component not found' })
      return
    }
    res.json(out)
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to update component.' })
  }
})

app.delete('/api/canvases/:id/components/:componentId', async (req, res) => {
  const out = await localStore.deleteComponentAsync(req.params.id, req.params.componentId)
  if (!out) {
    res.status(404).json({ error: 'component not found' })
    return
  }
  res.json(out)
})

app.post('/api/canvases/:id/components/:componentId/undelete', async (req, res) => {
  const out = await localStore.undeleteComponentAsync(req.params.id, req.params.componentId)
  if (!out) {
    res.status(404).json({ error: 'component not found' })
    return
  }
  res.json(out)
})

app.post('/api/frames/:frameId/instances', async (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>
  const component = typeof body.component === 'string' ? body.component.trim() : ''
  if (!component) {
    res.status(400).json({ error: 'component is required.' })
    return
  }
  try {
    const out = await localStore.insertComponentInstanceAsync(req.params.frameId, {
      component,
      ...(body.props && typeof body.props === 'object' ? { props: body.props as Record<string, string> } : {}),
      ...(typeof body.target === 'string' ? { target: body.target } : {}),
      ...(typeof body.position === 'string' ? { position: body.position } : {}),
    })
    res.json(out)
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to insert component instance.' })
  }
})

app.patch('/api/frames/:frameId/instances', async (req, res) => {
  const changes = Array.isArray(req.body?.changes) ? req.body.changes : []
  try {
    const out = await localStore.changeComponentInstancesAsync(req.params.frameId, changes)
    res.json(out)
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to update instances.' })
  }
})

/* ---- Fonts Manager (/api/fonts + /assets/fonts/:filename) ---- */

app.get('/api/fonts', (_req, res) => {
  res.json(localStore.getFontsState())
})

app.get('/api/canvases/:id/fonts', (_req, res) => {
  res.json(localStore.getFontsState().customFonts)
})

app.post(
  '/api/fonts',
  express.raw({
    type: ['font/*', 'application/font-*', 'application/x-font-*', 'application/octet-stream'],
    limit: '11mb',
  }),
  async (req, res) => {
    let filename = ''
    let bytes: Uint8Array | null = null
    let family: string | undefined
    let weight: string | undefined
    let style: string | undefined

    const headerStr = (name: string): string | undefined => {
      const val = req.headers[name]
      if (typeof val !== 'string' || !val.trim()) return undefined
      try {
        return decodeURIComponent(val.trim())
      } catch {
        return val.trim()
      }
    }

    if (Buffer.isBuffer(req.body)) {
      bytes = req.body
      filename = headerStr('x-file-name') ?? headerStr('x-filename') ?? 'font.woff2'
      family = headerStr('x-font-family')
      weight = headerStr('x-font-weight')
      style = headerStr('x-font-style')
    } else if (typeof req.body === 'object' && req.body !== null) {
      const body = req.body as Record<string, unknown>
      filename = typeof body.filename === 'string' ? body.filename : 'font.woff2'
      if (typeof body.base64 === 'string') {
        const cleanedB64 = body.base64.replace(/^data:[^;]+;base64,/, '')
        bytes = Buffer.from(cleanedB64, 'base64')
      }
      if (typeof body.family === 'string') family = body.family
      if (typeof body.weight === 'string') weight = body.weight
      if (typeof body.style === 'string') style = body.style
    }

    if (!bytes) {
      res.status(400).json({ error: 'Font payload is required.' })
      return
    }

    try {
      const font = await localStore.uploadFontAsync({ filename, bytes, family, weight, style })
      res.json(font)
    } catch (err) {
      if (err instanceof FontStoreError) {
        res.status(err.status).json({ error: err.message })
        return
      }
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to upload font.' })
    }
  },
)

app.delete('/api/fonts/:id', async (req, res) => {
  const ok = await localStore.deleteFontAsync(req.params.id)
  if (!ok) {
    res.status(404).json({ error: 'Font not found.' })
    return
  }
  res.json({ ok: true })
})

app.put('/api/fonts/google', async (req, res) => {
  const families: unknown = req.body?.families
  if (!Array.isArray(families)) {
    res.status(400).json({ error: 'families must be an array of strings.' })
    return
  }
  const clean = families.filter((f): f is string => typeof f === 'string')
  const state = await localStore.setGoogleFontsAsync(clean)
  res.json(state)
})

function serveWorkspaceFont(req: express.Request, res: express.Response, next: express.NextFunction): void {
  const rawName = String(req.params.filename ?? '')
  const safeName = path.basename(rawName)
  if (!safeName || safeName !== rawName || safeName.includes('..')) {
    next()
    return
  }
  const mime = fontMimeFromFilename(safeName)
  if (!mime) {
    next()
    return
  }
  const fontsDir = fontsAssetsDir(localStore.getWorkspaceRoot())
  const absPath = path.resolve(fontsDir, safeName)
  if (!absPath.startsWith(fontsDir + path.sep) || !existsSync(absPath)) {
    next()
    return
  }
  try {
    if (!statSync(absPath).isFile()) {
      next()
      return
    }
    applyCrossOriginAssetHeaders(res)
    res.type(mime).sendFile(safeName, { root: fontsDir, dotfiles: 'allow' })
  } catch {
    next()
  }
}

app.options('/assets/fonts/:filename', (_req, res) => {
  applyCrossOriginAssetHeaders(res)
  res.sendStatus(204)
})
app.options('/_preview/assets/fonts/:filename', (_req, res) => {
  applyCrossOriginAssetHeaders(res)
  res.sendStatus(204)
})
app.get('/assets/fonts/:filename', serveWorkspaceFont)
app.get('/_preview/assets/fonts/:filename', serveWorkspaceFont)

/* ---- Studio UI Theme Overrides (.canvas/ui-theme.css) ---- */

app.get('/api/ui-theme', (_req, res) => {
  const state = uiThemeWatcher.getState()
  res.json({
    exists: state.exists,
    css: state.css,
    path: state.path,
    updatedAt: state.updatedAt,
  })
})

app.post('/api/ui-theme', async (req, res) => {
  const css: unknown = req.body?.css
  if (typeof css !== 'string') {
    res.status(400).json({ ok: false, error: 'css must be a string.' })
    return
  }
  try {
    const state = await uiThemeWatcher.write(css)
    broadcast(DEFAULT_CANVAS_ID, {
      type: 'ui-theme:updated',
      css: state.css,
      exists: state.exists,
      updatedAt: state.updatedAt,
    })
    res.json({
      ok: true,
      exists: state.exists,
      css: state.css,
      path: state.path,
      updatedAt: state.updatedAt,
    })
  } catch (err) {
    res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Failed to save UI theme.' })
  }
})

app.delete('/api/ui-theme', (_req, res) => {
  const state = uiThemeWatcher.reset()
  broadcast(DEFAULT_CANVAS_ID, {
    type: 'ui-theme:updated',
    css: state.css,
    exists: state.exists,
    updatedAt: state.updatedAt,
  })
  res.json({
    ok: true,
    exists: state.exists,
    css: state.css,
    path: state.path,
    updatedAt: state.updatedAt,
  })
})

/* ---- Copilot Relay (explicit user-configured provider endpoints) ---- */

app.post('/api/copilot/ping', async (req, res) => {
  const rawUrl = typeof req.body?.url === 'string' ? req.body.url.trim() : ''
  if (!rawUrl) {
    res.status(400).json({ ok: false, reachable: false, latencyMs: 0, error: 'url must be a non-empty string.' })
    return
  }
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    res.status(400).json({ ok: false, reachable: false, latencyMs: 0, error: 'Invalid provider URL.' })
    return
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    res
      .status(400)
      .json({ ok: false, reachable: false, latencyMs: 0, error: 'Only http:// and https:// URLs are allowed.' })
    return
  }
  if (!LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) {
    res.json({
      ok: true,
      reachable: false,
      latencyMs: 0,
      error: 'Only loopback endpoints are probed without model tokens.',
    })
    return
  }
  const targetUrl = `${parsed.origin}/`
  const startedAt = performance.now()
  const rawTimeout = typeof req.body?.timeoutMs === 'number' && req.body.timeoutMs > 0 ? req.body.timeoutMs : 2000
  const pingTimeoutMs = Math.min(10_000, Math.max(100, rawTimeout))
  const clientAbort = new AbortController()
  // `res` close fires on finish or on client disconnect (`req` close fires once the body is read)
  res.on('close', () => {
    if (!res.writableEnded) clientAbort.abort(new Error('Client disconnected'))
  })
  try {
    const signal = AbortSignal.any([clientAbort.signal, AbortSignal.timeout(pingTimeoutMs)])
    let upstream = await fetch(targetUrl, {
      method: 'HEAD',
      signal,
    })
    if (upstream.status === 405 || upstream.status === 501) {
      upstream = await fetch(targetUrl, {
        method: 'GET',
        signal: AbortSignal.any([clientAbort.signal, AbortSignal.timeout(pingTimeoutMs)]),
      })
    }
    const latencyMs = Math.max(1, Math.round(performance.now() - startedAt))
    res.json({
      ok: true,
      reachable: upstream.status < 500,
      latencyMs,
      status: upstream.status,
    })
  } catch (err) {
    if (clientAbort.signal.aborted || res.writableEnded) return
    const latencyMs = Math.max(1, Math.round(performance.now() - startedAt))
    const isTimeout = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')
    res.json({
      ok: true,
      reachable: false,
      latencyMs,
      ...(isTimeout ? { timedOut: true } : {}),
      error: isTimeout
        ? `Endpoint timed out after ${pingTimeoutMs}ms`
        : err instanceof Error
          ? err.message
          : 'Endpoint unreachable',
    })
  }
})

app.post('/api/copilot/chat', async (req, res) => {
  const rawUrl = typeof req.body?.url === 'string' ? req.body.url.trim() : ''
  if (!rawUrl) {
    res.status(400).json({ ok: false, error: 'url must be a non-empty string.' })
    return
  }
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    res.status(400).json({ ok: false, error: 'Invalid provider URL.' })
    return
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    res.status(400).json({ ok: false, error: 'Only http:// and https:// provider URLs are allowed.' })
    return
  }
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (typeof req.body?.headers === 'object' && req.body.headers !== null) {
    for (const [k, v] of Object.entries(req.body.headers as Record<string, unknown>)) {
      if (typeof v === 'string' && v.trim()) headers[k] = v
    }
  }
  const rawTimeout = typeof req.body?.timeoutMs === 'number' && req.body.timeoutMs > 0 ? req.body.timeoutMs : 30_000
  const chatTimeoutMs = Math.min(120_000, Math.max(100, rawTimeout))
  const clientAbort = new AbortController()
  // `res` close fires on finish or on client disconnect (`req` close fires once the body is read)
  res.on('close', () => {
    if (!res.writableEnded) clientAbort.abort(new Error('Client aborted request'))
  })
  const bodyText = typeof req.body?.body === 'string' ? req.body.body : JSON.stringify(req.body?.payload ?? {})
  try {
    const upstream = await fetch(parsed.toString(), {
      method: 'POST',
      headers,
      body: bodyText,
      signal: AbortSignal.any([clientAbort.signal, AbortSignal.timeout(chatTimeoutMs)]),
    })
    const text = await upstream.text()
    if (res.writableEnded) return
    res.json({
      ok: upstream.ok,
      status: upstream.status,
      contentType: upstream.headers.get('content-type') ?? 'application/json',
      body: text,
    })
  } catch (err) {
    if (clientAbort.signal.aborted || res.writableEnded) return
    const isTimeout = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')
    res.status(isTimeout ? 504 : 502).json({
      ok: false,
      error: isTimeout
        ? `Provider request timed out after ${chatTimeoutMs}ms.`
        : err instanceof Error
          ? err.message
          : 'Provider request failed.',
    })
  }
})

/* ---- Project Memory (Guidelines, References, Decisions, Proposals) ---- */

app.get('/api/canvases/:id/guidelines/:name/history', (req, res) => {
  res.json(localStore.getGuidelineHistory(req.params.name))
})

app.put('/api/canvases/:id/guidelines/:name', async (req, res) => {
  const markdown = typeof req.body?.markdown === 'string' ? req.body.markdown : ''
  const title = typeof req.body?.title === 'string' ? req.body.title : undefined
  const out = await localStore.setGuidelineAsync(req.params.id, req.params.name, markdown, title, LOCAL_ACTOR.name)
  if (!out) {
    res.status(404).json({ error: 'canvas not found' })
    return
  }
  res.json(out)
})

app.post('/api/canvases/:id/references', async (req, res) => {
  const frameId = typeof req.body?.frameId === 'string' ? req.body.frameId.trim() : ''
  if (!frameId) {
    res.status(400).json({ error: 'frameId is required.' })
    return
  }
  const ref = await localStore.pinReferenceAsync(req.params.id, frameId, LOCAL_ACTOR.name)
  if (!ref) {
    res.status(404).json({ error: 'canvas or frame not found' })
    return
  }
  res.json(ref)
})

app.delete('/api/canvases/:id/references/:refId', async (req, res) => {
  const removed = await localStore.unpinReferenceAsync(req.params.id, req.params.refId)
  if (!removed) {
    res.status(404).json({ error: 'reference not found' })
    return
  }
  res.json({ ok: true })
})

app.post('/api/canvases/:id/decisions', async (req, res) => {
  const text = typeof req.body?.text === 'string' ? req.body.text.trim() : ''
  if (!text) {
    res.status(400).json({ error: 'text is required.' })
    return
  }
  const source =
    req.body?.source === 'feedback' || req.body?.source === 'comment' || req.body?.source === 'chat'
      ? req.body.source
      : 'chat'
  const decision = await localStore.addDecisionAsync(req.params.id, {
    text,
    ...(typeof req.body?.summary === 'string' ? { summary: req.body.summary } : {}),
    source,
    ...(typeof req.body?.frameId === 'string' ? { frameId: req.body.frameId } : {}),
    ...(typeof req.body?.from === 'string' ? { from: req.body.from } : {}),
    ...(typeof req.body?.agentName === 'string' ? { agentName: req.body.agentName } : {}),
  })
  if (!decision) {
    res.status(404).json({ error: 'canvas not found' })
    return
  }
  res.json(decision)
})

app.post('/api/canvases/:id/proposals', async (req, res) => {
  const guideName = typeof req.body?.guideName === 'string' ? req.body.guideName.trim() : ''
  const rule = typeof req.body?.rule === 'string' ? req.body.rule.trim() : ''
  const rationale = typeof req.body?.rationale === 'string' ? req.body.rationale.trim() : ''
  if (!guideName || !rule || !rationale) {
    res.status(400).json({ error: 'guideName, rule, and rationale are required.' })
    return
  }
  const proposal = await localStore.addProposalAsync(req.params.id, {
    guideName,
    ...(typeof req.body?.guideTitle === 'string' ? { guideTitle: req.body.guideTitle } : {}),
    rule,
    rationale,
    ...(Array.isArray(req.body?.basedOn)
      ? { basedOn: req.body.basedOn.filter((x: unknown): x is string => typeof x === 'string') }
      : {}),
  })
  if (!proposal) {
    res.status(404).json({ error: 'canvas not found' })
    return
  }
  res.json(proposal)
})

app.post('/api/canvases/:id/proposals/:proposalId', async (req, res) => {
  const accept = Boolean(req.body?.accept)
  const proposal = await localStore.resolveProposalAsync(req.params.id, req.params.proposalId, accept, LOCAL_ACTOR.name)
  if (!proposal) {
    res.status(404).json({ error: 'proposal not found' })
    return
  }
  res.json(proposal)
})

/* ---- Comments (Plugin-backed local thread persistence) ---- */

app.get('/api/canvases/:id/comments', (req, res) => {
  res.json({
    comments: localStore.getComments(req.params.id),
    session: sessionManager.getState(),
  })
})

app.post('/api/canvases/:id/comments', async (req, res) => {
  const text = typeof req.body?.text === 'string' ? req.body.text.trim() : ''
  const pageId = typeof req.body?.pageId === 'string' ? req.body.pageId.trim() : 'page-1'
  const x = typeof req.body?.x === 'number' && Number.isFinite(req.body.x) ? req.body.x : 0
  const y = typeof req.body?.y === 'number' && Number.isFinite(req.body.y) ? req.body.y : 0
  if (!text) {
    res.status(400).json({ error: 'text is required.' })
    return
  }
  const comment = await localStore.addCommentAsync({
    canvasId: req.params.id,
    pageId,
    x,
    y,
    text,
    ...(typeof req.body?.from === 'string' ? { from: req.body.from } : {}),
  })
  res.json(comment)
})

app.post('/api/frames/:frameId/element-id', (req, res) => {
  const selector = typeof req.body?.selector === 'string' ? req.body.selector.trim() : ''
  if (!selector) {
    res.status(400).json({ error: 'selector is required.' })
    return
  }
  const frame = localStore.getFrame(req.params.frameId)
  if (!frame) {
    res.status(404).json({ error: 'frame not found' })
    return
  }
  const stamped = localStore.stampElementId(frame.id, selector)
  if (!stamped) {
    res.status(404).json({ error: 'element not found' })
    return
  }
  res.json(stamped)
})

app.post('/api/frames/:frameId/comments', async (req, res) => {
  const text = typeof req.body?.text === 'string' ? req.body.text.trim() : ''
  if (!text) {
    res.status(400).json({ error: 'text is required.' })
    return
  }
  const frame = localStore.getFrame(req.params.frameId)
  if (!frame) {
    res.status(404).json({ error: 'frame not found' })
    return
  }
  let elementId =
    typeof req.body?.elementId === 'string' && req.body.elementId.trim() ? req.body.elementId.trim() : undefined
  const selector = typeof req.body?.selector === 'string' ? req.body.selector.trim() : ''
  if (
    !elementId &&
    selector &&
    selector.toLowerCase() !== FRAME_COMMENT_SELECTOR &&
    selector.toLowerCase() !== 'body:nth-of-type(1)'
  ) {
    elementId = localStore.stampElementId(frame.id, selector)?.elementId
  }
  const comment = await localStore.addCommentAsync({
    canvasId: frame.canvasId,
    frameId: frame.id,
    ...(elementId ? { elementId } : {}),
    snippet: typeof req.body?.snippet === 'string' ? req.body.snippet : '',
    ...(typeof req.body?.x === 'number' && Number.isFinite(req.body.x) ? { x: req.body.x } : {}),
    ...(typeof req.body?.y === 'number' && Number.isFinite(req.body.y) ? { y: req.body.y } : {}),
    ...(req.body?.elementOrigin &&
    typeof req.body.elementOrigin.x === 'number' &&
    typeof req.body.elementOrigin.y === 'number'
      ? { elementOrigin: { x: req.body.elementOrigin.x, y: req.body.elementOrigin.y } }
      : {}),
    text,
    ...(typeof req.body?.from === 'string' ? { from: req.body.from } : {}),
  })
  res.json(comment)
})

app.post('/api/comments/:id/replies', async (req, res) => {
  const text = typeof req.body?.text === 'string' ? req.body.text.trim() : ''
  if (!text) {
    res.status(400).json({ error: 'text is required.' })
    return
  }
  const reply = await localStore.replyCommentAsync(req.params.id, {
    text,
    ...(typeof req.body?.from === 'string' ? { from: req.body.from } : {}),
  })
  if (!reply) {
    res.status(404).json({ error: 'comment not found' })
    return
  }
  res.json(reply)
})

app.post('/api/comments/:id/resolve', async (req, res) => {
  const explicit = typeof req.body?.resolved === 'boolean' ? req.body.resolved : undefined
  const resolvedBy =
    typeof req.body?.from === 'string' && req.body.from.trim() ? req.body.from.trim() : LOCAL_ACTOR.name
  const updated = await localStore.resolveCommentAsync(req.params.id, resolvedBy, explicit)
  if (!updated) {
    res.status(404).json({ error: 'comment not found' })
    return
  }
  res.json(updated)
})

app.patch('/api/comments/:id/anchor', async (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>
  const x = typeof body.x === 'number' && Number.isFinite(body.x) ? body.x : 0
  const y = typeof body.y === 'number' && Number.isFinite(body.y) ? body.y : 0
  const rawOrigin = body.elementOrigin as { x?: unknown; y?: unknown } | undefined
  const elementOrigin =
    rawOrigin &&
    typeof rawOrigin.x === 'number' &&
    Number.isFinite(rawOrigin.x) &&
    typeof rawOrigin.y === 'number' &&
    Number.isFinite(rawOrigin.y)
      ? { x: rawOrigin.x, y: rawOrigin.y }
      : undefined
  let anchor: Parameters<typeof localStore.moveCommentAnchorAsync>[1]
  if (typeof body.frameId === 'string' && body.frameId.trim()) {
    const frameId = body.frameId.trim()
    let elementId = typeof body.elementId === 'string' && body.elementId.trim() ? body.elementId.trim() : undefined
    const selector = typeof body.selector === 'string' ? body.selector.trim() : ''
    if (
      !elementId &&
      selector &&
      selector.toLowerCase() !== FRAME_COMMENT_SELECTOR &&
      selector.toLowerCase() !== 'body:nth-of-type(1)'
    ) {
      elementId = localStore.stampElementId(frameId, selector)?.elementId
    }
    anchor = {
      frameId,
      ...(selector ? { selector } : {}),
      ...(elementId ? { elementId } : {}),
      ...(typeof body.snippet === 'string' ? { snippet: body.snippet } : {}),
      x,
      y,
      ...(elementOrigin ? { elementOrigin } : {}),
    }
  } else {
    anchor = {
      pageId: typeof body.pageId === 'string' ? body.pageId : 'page-1',
      x,
      y,
    }
  }
  const updated = await localStore.moveCommentAnchorAsync(req.params.id, anchor)
  if (!updated) {
    res.status(404).json({ error: 'comment not found' })
    return
  }
  res.json(updated)
})

/* ---- Webhooks (Plugin-backed local HMAC webhook manager) ---- */

app.get('/api/webhooks', (_req, res) => {
  res.json(listWebhooks(localStore.getWorkspaceRoot()))
})

app.post('/api/webhooks', async (req, res) => {
  try {
    const created = await createWebhook(localStore.getWorkspaceRoot(), {
      url: typeof req.body?.url === 'string' ? req.body.url : '',
      events: req.body?.events,
    })
    res.json(created)
  } catch (err) {
    if (err instanceof WebhookStoreError) {
      res.status(err.status).json({ error: err.message })
      return
    }
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to create webhook.' })
  }
})

app.patch('/api/webhooks/:id', async (req, res) => {
  try {
    const updated = await updateWebhook(localStore.getWorkspaceRoot(), req.params.id, {
      ...(typeof req.body?.url === 'string' ? { url: req.body.url } : {}),
      ...(req.body?.events !== undefined ? { events: req.body.events } : {}),
      ...(typeof req.body?.enabled === 'boolean' ? { enabled: req.body.enabled } : {}),
    })
    if (!updated) {
      res.status(404).json({ error: 'webhook not found' })
      return
    }
    res.json(updated)
  } catch (err) {
    if (err instanceof WebhookStoreError) {
      res.status(err.status).json({ error: err.message })
      return
    }
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to update webhook.' })
  }
})

app.delete('/api/webhooks/:id', async (req, res) => {
  const ok = await deleteWebhook(localStore.getWorkspaceRoot(), req.params.id)
  if (!ok) {
    res.status(404).json({ error: 'webhook not found' })
    return
  }
  res.json({ ok: true })
})

app.post('/api/webhooks/:id/rotate', async (req, res) => {
  const rotated = await rotateWebhookSecret(localStore.getWorkspaceRoot(), req.params.id)
  if (!rotated) {
    res.status(404).json({ error: 'webhook not found' })
    return
  }
  res.json(rotated)
})

app.post('/api/webhooks/:id/test', async (req, res) => {
  const result = await testWebhook(localStore.getWorkspaceRoot(), req.params.id)
  if (!result) {
    res.status(404).json({ error: 'webhook not found' })
    return
  }
  res.json(result)
})

/* ---- Import Studio Safe URL Fetch ---- */

const MAX_IMPORT_FETCH_BYTES = 2 * 1024 * 1024

async function fetchRemoteDocument(
  rawUrl: string,
  accept: string,
  timeoutMs = 8000,
): Promise<{ ok: true; url: URL; text: string } | { ok: false; status: number; error: string }> {
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    return { ok: false, status: 400, error: 'Invalid URL.' }
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, status: 400, error: 'Only http:// and https:// URLs are supported.' }
  }
  try {
    const upstream = await fetch(parsed.toString(), {
      method: 'GET',
      headers: { Accept: accept },
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (!upstream.ok) {
      return { ok: false, status: 502, error: `Upstream returned HTTP ${upstream.status}.` }
    }
    const contentLengthHeader = upstream.headers.get('content-length')
    if (contentLengthHeader && Number(contentLengthHeader) > MAX_IMPORT_FETCH_BYTES) {
      return { ok: false, status: 413, error: 'Remote page exceeds 2 MB limit.' }
    }
    const buf = new Uint8Array(await upstream.arrayBuffer())
    if (buf.byteLength > MAX_IMPORT_FETCH_BYTES) {
      return { ok: false, status: 413, error: 'Remote page exceeds 2 MB limit.' }
    }
    return { ok: true, url: parsed, text: new TextDecoder().decode(buf) }
  } catch (err) {
    return { ok: false, status: 502, error: err instanceof Error ? err.message : 'Failed to fetch URL.' }
  }
}

app.post('/api/imports/fetch-url', async (req, res) => {
  const rawUrl = typeof req.body?.url === 'string' ? req.body.url.trim() : ''
  if (!rawUrl) {
    res.status(400).json({ ok: false, error: 'url is required.' })
    return
  }
  const fetched = await fetchRemoteDocument(rawUrl, 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.8')
  if (!fetched.ok) {
    res.status(fetched.status).json({ ok: false, error: fetched.error })
    return
  }
  const parsed = fetched.url
  const stripped = fetched.text
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<iframe\b[^>]*>[\s\S]*?<\/iframe>/gi, '')
    .replace(
      /<(?:frame|frameset|object|embed|applet|noscript|base)\b[^>]*?(?:\/>|>[\s\S]*?<\/(?:frame|frameset|object|embed|applet|noscript|base)>)/gi,
      '',
    )
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/javascript:/gi, '')

  const titleMatch = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(stripped)
  const title = titleMatch?.[1]?.replace(/\s+/g, ' ').trim() || parsed.hostname

  const styleBlocks: string[] = []
  const styleRe = /<style\b[^>]*>([\s\S]*?)<\/style>/gi
  let styleMatch: RegExpExecArray | null
  while ((styleMatch = styleRe.exec(stripped)) !== null) {
    if (styleMatch[1]) styleBlocks.push(styleMatch[1])
  }
  const styles = styleBlocks.join('\n')

  const tokens: Array<{ name: string; value: string }> = []
  const seenTokens = new Set<string>()
  const varRe = /(--[a-z0-9-]+)\s*:\s*([^;{}\n]+)/gi
  let varMatch: RegExpExecArray | null
  while ((varMatch = varRe.exec(styles)) !== null) {
    const name = varMatch[1]!.trim()
    const value = varMatch[2]!.trim()
    if (!seenTokens.has(name) && value) {
      seenTokens.add(name)
      tokens.push({ name, value })
    }
  }

  const bodyMatch = /<body\b[^>]*>([\s\S]*?)<\/body>/i.exec(stripped)
  const bodyHtml = (bodyMatch?.[1] ?? stripped).trim()

  res.json({
    ok: true,
    url: parsed.toString(),
    title,
    styles,
    tokens: tokens.slice(0, 80),
    bodyHtml,
  })
})

const STATIC_DISCOVERY_EXT = /\.(?:png|jpe?g|gif|webp|svg|ico|css|m?js|pdf|woff2?|ttf|eot|mp4|webm|zip|json|xml)$/i

app.post('/api/imports/discover', async (req, res) => {
  const rawUrl = typeof req.body?.url === 'string' ? req.body.url.trim() : ''
  if (!rawUrl) {
    res.status(400).json({ ok: false, error: 'url is required.' })
    return
  }
  const fetched = await fetchRemoteDocument(rawUrl, 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.8')
  if (!fetched.ok) {
    res.status(fetched.status).json({ ok: false, error: fetched.error })
    return
  }
  const parsed = fetched.url
  const titleMatch = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(fetched.text)
  const title = titleMatch?.[1]?.replace(/\s+/g, ' ').trim() || parsed.hostname

  const pages: Array<{ url: string; label: string; pathname: string }> = []
  const seen = new Set<string>()
  const addCandidate = (rawHref: string, rawLabel?: string) => {
    if (pages.length >= 24) return
    let resolved: URL
    try {
      resolved = new URL(rawHref, parsed)
    } catch {
      return
    }
    if (resolved.origin !== parsed.origin) return
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') return
    resolved.hash = ''
    if (STATIC_DISCOVERY_EXT.test(resolved.pathname)) return
    const key = resolved.toString()
    if (seen.has(key)) return
    seen.add(key)
    const cleanLabel = rawLabel
      ?.replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
    pages.push({
      url: key,
      pathname: `${resolved.pathname || '/'}${resolved.search}`,
      label: cleanLabel || (resolved.pathname === '/' ? title : resolved.pathname),
    })
  }

  addCandidate(parsed.toString(), title)
  const linkRe = /<a\b[^>]*href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>([\s\S]*?)<\/a>/gi
  let m: RegExpExecArray | null
  while ((m = linkRe.exec(fetched.text)) !== null && pages.length < 24) {
    const href = (m[1] ?? m[2] ?? m[3] ?? '').trim()
    if (!href || href.startsWith('#') || href.startsWith('mailto:') || href.startsWith('tel:')) continue
    addCandidate(href, m[4] ?? '')
  }

  if (pages.length < 24) {
    const sitemapRes = await fetchRemoteDocument(`${parsed.origin}/sitemap.xml`, 'application/xml,text/xml', 2000)
    if (sitemapRes.ok) {
      const locRe = /<loc\b[^>]*>([\s\S]*?)<\/loc>/gi
      while ((m = locRe.exec(sitemapRes.text)) !== null && pages.length < 24) {
        const loc = (m[1] ?? '').trim()
        if (loc) addCandidate(loc)
      }
    }
  }

  res.json({
    ok: true,
    origin: parsed.origin,
    title,
    pages,
  })
})

/* ---- Local Minimal Compatibility Routes ---- */

app.get('/api/canvases/:id/skills', (_req, res) => {
  res.json({ skills: [], scope: null })
})

app.get('/api/canvases/:id/agents', (_req, res) => {
  res.json([])
})

app.get('/api/canvases/:id/people', (_req, res) => {
  res.json([])
})

/* ---- Workspace Assets (/api/assets + /assets/:filename) ---- */

const ALLOWED_ASSET_MIMES: Record<string, string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
  'image/svg+xml': '.svg',
  'image/gif': '.gif',
}
const MAX_ASSET_BYTES = 10 * 1024 * 1024

function sanitizeAssetFilename(rawName: string, mimeType: string): string {
  const base = path.basename(rawName.trim().replace(/\\/g, '/'))
  const cleaned = base.replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^\.+/, '')
  const fallbackExt = ALLOWED_ASSET_MIMES[mimeType] ?? '.bin'
  if (!cleaned) return `asset-${Date.now()}${fallbackExt}`
  if (!path.extname(cleaned)) return `${cleaned}${fallbackExt}`
  return cleaned
}

function assetMimeFromFilename(filename: string): string {
  const ext = path.extname(filename).toLowerCase()
  switch (ext) {
    case '.png':
      return 'image/png'
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg'
    case '.webp':
      return 'image/webp'
    case '.svg':
      return 'image/svg+xml'
    case '.gif':
      return 'image/gif'
    default:
      return 'application/octet-stream'
  }
}

app.post(
  '/api/assets',
  express.raw({ type: ['image/*', 'application/octet-stream'], limit: '11mb' }),
  async (req, res) => {
    let filename = ''
    let mimeType = ''
    let bytes: Uint8Array | null = null

    if (Buffer.isBuffer(req.body)) {
      const rawMime =
        typeof req.headers['content-type'] === 'string'
          ? req.headers['content-type'].split(';')[0]!.trim().toLowerCase()
          : ''
      mimeType = rawMime
      const headerName =
        typeof req.headers['x-filename'] === 'string' ? decodeURIComponent(req.headers['x-filename']) : 'upload'
      filename = headerName
      bytes = req.body
    } else if (typeof req.body === 'object' && req.body !== null) {
      const body = req.body as Record<string, unknown>
      mimeType = typeof body.mimeType === 'string' ? body.mimeType.split(';')[0]!.trim().toLowerCase() : ''
      filename = typeof body.filename === 'string' ? body.filename : 'upload'
      if (typeof body.base64 === 'string') {
        const cleanedB64 = body.base64.replace(/^data:[^;]+;base64,/, '')
        bytes = Buffer.from(cleanedB64, 'base64')
      }
    }

    if (!ALLOWED_ASSET_MIMES[mimeType]) {
      res.status(400).json({ ok: false, error: `Unsupported asset MIME type "${mimeType}".` })
      return
    }
    if (!bytes || bytes.byteLength === 0) {
      res.status(400).json({ ok: false, error: 'Asset payload must not be empty.' })
      return
    }
    if (bytes.byteLength > MAX_ASSET_BYTES) {
      res.status(413).json({ ok: false, error: `Asset exceeds 10 MB limit (${bytes.byteLength} bytes).` })
      return
    }

    const safeFilename = sanitizeAssetFilename(filename, mimeType)
    const assetsDir = path.resolve(localStore.getWorkspaceRoot(), 'assets')
    const absPath = path.resolve(assetsDir, safeFilename)
    if (!absPath.startsWith(assetsDir + path.sep)) {
      res.status(400).json({ ok: false, error: 'Invalid asset filename.' })
      return
    }

    await flushBinaryToDisk(absPath, bytes)
    res.json({
      ok: true,
      path: `./assets/${safeFilename}`,
      filename: safeFilename,
      mimeType,
      size: bytes.byteLength,
    })
  },
)

function serveWorkspaceAsset(req: express.Request, res: express.Response, next: express.NextFunction): void {
  const rawName = String(req.params.filename ?? '')
  const safeName = path.basename(rawName)
  if (!safeName || safeName !== rawName || safeName.includes('..')) {
    next()
    return
  }
  const assetsDir = path.resolve(localStore.getWorkspaceRoot(), 'assets')
  const absPath = path.resolve(assetsDir, safeName)
  if (!absPath.startsWith(assetsDir + path.sep) || !existsSync(absPath)) {
    next()
    return
  }
  try {
    if (!statSync(absPath).isFile()) {
      next()
      return
    }
    applyCrossOriginAssetHeaders(res)
    res.type(assetMimeFromFilename(safeName)).sendFile(safeName, { root: assetsDir, dotfiles: 'allow' })
  } catch {
    next()
  }
}

app.options('/assets/:filename', (_req, res) => {
  applyCrossOriginAssetHeaders(res)
  res.sendStatus(204)
})
app.options('/_preview/assets/:filename', (_req, res) => {
  applyCrossOriginAssetHeaders(res)
  res.sendStatus(204)
})
app.get('/assets/:filename', serveWorkspaceAsset)
app.get('/_preview/assets/:filename', serveWorkspaceAsset)

/* ---- Production SPA Fallback ---- */

if (env.NODE_ENV === 'production') {
  const dist = path.join(env.WORKSPACE_ROOT, 'dist')
  app.use(express.static(dist))
  app.get('/assets/{*splat}', (_req, res) => res.sendStatus(404))
  app.get('/{*splat}', (_req, res) => res.sendFile('index.html', { root: dist }))
}

/* ---- HTTP + WebSocket Server ---- */

const server = http.createServer(app)
const wss = new WebSocketServer({ server, path: '/ws' })

function parseClientMessage(raw: WebSocket.RawData): ClientMessage | undefined {
  let data: unknown
  try {
    data = JSON.parse(String(raw))
  } catch {
    return undefined
  }
  const parsed = clientMessageSchema.safeParse(data)
  return parsed.success ? parsed.data : undefined
}

wss.on('connection', (ws) => {
  ws.on('message', (raw) => {
    const msg = parseClientMessage(raw)
    if (!msg) return

    if (msg.type === 'join') {
      const canvas = localStore.getCanvas(msg.canvasId)
      if (!canvas) {
        ws.close(4404, 'not found')
        return
      }
      const pages = canvasPages(canvas)
      const loadedPageIds = pages.map((page) => page.id)
      const presence: Presence = {
        clientId: msg.clientId,
        userId: 'local',
        name: msg.name || LOCAL_ACTOR.name,
        color: colorFor(msg.clientId),
        kind: msg.kind,
        activeFrameId: null,
      }
      const conn: RoomConn = {
        ws,
        canvasId: canvas.id,
        presence,
        pages: new Set(loadedPageIds),
      }
      conns.set(ws, conn)

      const others = room(canvas.id)
        .filter((c) => c.ws !== ws)
        .map((c) => c.presence)

      const memory = localStore.getMemoryState()
      const comments = localStore.getComments(canvas.id)

      send(ws, {
        type: 'init',
        canvas: { ...withWireComponents(canvas), role: 'edit' },
        loadedPageIds,
        presences: others,
        activity: [],
        tasks: [],
        feedback: [],
        comments,
        decisions: memory.decisions,
        proposals: memory.proposals,
        selfColor: presence.color,
        serverBuild: 'dev',
      })
      send(ws, { type: 'ai:undo-state', aiUndo: localStore.getAiUndoState() })
      const uiTheme = uiThemeWatcher.getState()
      send(ws, {
        type: 'ui-theme:updated',
        css: uiTheme.css,
        exists: uiTheme.exists,
        updatedAt: uiTheme.updatedAt,
      })
      broadcast(canvas.id, { type: 'presence:join', presence }, presence.clientId)
      return
    }

    const conn = conns.get(ws)
    if (!conn) return
    const canvas = localStore.getCanvas(conn.canvasId)
    if (!canvas) return

    switch (msg.type) {
      case 'page:load': {
        const frames: Frame[] = pageFrames(canvas, msg.pageId)
        conn.pages.add(msg.pageId)
        send(ws, { type: 'page:frames', pageId: msg.pageId, frames })
        break
      }
      case 'pages:shown': {
        for (const pageId of msg.pageIds) {
          conn.pages.add(pageId)
        }
        break
      }
      case 'cursor':
        conn.presence.cursor = { x: msg.x, y: msg.y }
        broadcast(
          conn.canvasId,
          { type: 'cursor', clientId: conn.presence.clientId, x: msg.x, y: msg.y },
          conn.presence.clientId,
        )
        break
      case 'viewport':
        conn.presence.viewport = msg.viewport
        broadcast(
          conn.canvasId,
          { type: 'viewport', clientId: conn.presence.clientId, viewport: msg.viewport },
          conn.presence.clientId,
        )
        break
      case 'editing':
        conn.presence.activeFrameId = msg.frameId
        broadcast(
          conn.canvasId,
          { type: 'editing', clientId: conn.presence.clientId, frameId: msg.frameId },
          conn.presence.clientId,
        )
        break
      case 'frame:drag':
        broadcast(
          conn.canvasId,
          {
            type: 'frame:drag',
            clientId: conn.presence.clientId,
            frameId: msg.frameId,
            x: msg.x,
            y: msg.y,
            width: msg.width,
            height: msg.height,
            ...(msg.rotation !== undefined ? { rotation: msg.rotation } : {}),
          },
          conn.presence.clientId,
        )
        break
      case 'frame:rpc-response': {
        const pending = pendingFrameRpcs.get(msg.requestId)
        if (!pending) break
        if (msg.ok) {
          clearTimeout(pending.timer)
          pendingFrameRpcs.delete(msg.requestId)
          pending.resolve({ ok: true, timedOut: false, result: msg.result })
        } else {
          pending.remainingResponders -= 1
          if (pending.remainingResponders <= 0) {
            clearTimeout(pending.timer)
            pendingFrameRpcs.delete(msg.requestId)
            pending.resolve({ ok: false, timedOut: false, error: msg.error ?? 'RPC failed' })
          }
        }
        break
      }
      case 'session:join': {
        const clientId = msg.clientId || conn.presence.clientId
        const joined = sessionManager.joinRoom(msg.roomId, clientId, ws)
        send(ws, {
          type: 'session:joined',
          roomId: msg.roomId,
          peers: joined.peers,
          bufferedUpdates: joined.bufferedUpdates,
        })
        for (const peerWs of sessionManager.getRoomPeersExcept(msg.roomId, ws)) {
          send(peerWs, {
            type: 'session:peer-joined',
            roomId: msg.roomId,
            clientId,
          })
        }
        break
      }
      case 'session:yjs-update': {
        const recipients = sessionManager.relayYjsUpdate(
          msg.roomId,
          {
            iv: msg.iv,
            ciphertext: msg.ciphertext,
            senderId: msg.senderId,
            ...(msg.seq !== undefined ? { seq: msg.seq } : {}),
          },
          ws,
        )
        for (const peerWs of recipients) {
          send(peerWs, {
            type: 'session:yjs-update',
            roomId: msg.roomId,
            iv: msg.iv,
            ciphertext: msg.ciphertext,
            senderId: msg.senderId,
            ...(msg.seq !== undefined ? { seq: msg.seq } : {}),
          })
        }
        break
      }
      case 'session:ephemeral': {
        for (const peerWs of sessionManager.getRoomPeersExcept(msg.roomId, ws)) {
          send(peerWs, {
            type: 'session:ephemeral',
            roomId: msg.roomId,
            senderId: msg.senderId,
            ...(msg.iv !== undefined ? { iv: msg.iv } : {}),
            ...(msg.ciphertext !== undefined ? { ciphertext: msg.ciphertext } : {}),
            ...(msg.cursor !== undefined ? { cursor: msg.cursor } : {}),
            ...(msg.selection !== undefined ? { selection: msg.selection } : {}),
          })
        }
        break
      }
    }
  })

  ws.on('close', () => {
    sessionManager.leaveSocket(ws)
    const conn = conns.get(ws)
    if (!conn) return
    conns.delete(ws)
    broadcast(conn.canvasId, { type: 'presence:leave', clientId: conn.presence.clientId })
  })
})

/* ---- Runtime Discovery Lifecycle ---- */

const runtimeFilePath = path.join(env.WORKSPACE_ROOT, '.doop-runtime.json')
let activePort: number = env.PORT

function writeRuntimeFile(workspaceRoot: string, port: number): void {
  const runtimeInfo: DoopRuntimeInfo = {
    workspaceRoot,
    port,
    wsUrl: `ws://127.0.0.1:${port}/ws`,
    previewBaseUrl: `http://127.0.0.1:${port}/_preview`,
    pid: process.pid,
    startedAt: new Date().toISOString(),
  }
  writeFileSync(runtimeFilePath, JSON.stringify(runtimeInfo, null, 2) + '\n', 'utf8')
}

function cleanupRuntimeFile(): void {
  try {
    rmSync(runtimeFilePath, { force: true })
  } catch {
    /* ignore cleanup failure on shutdown */
  }
}

const unsubStoreBroadcast = localStore.onBroadcast((canvasId, msg, exceptClientId) => {
  broadcast(canvasId, msg, exceptClientId)
})

const unsubWorkspaceChange = localStore.onWorkspaceChange((nextRoot) => {
  writeRuntimeFile(nextRoot, activePort)
  void sessionManager.attachWorkspace(nextRoot)
  pluginBootPromise = null
  void pluginHost.reload(nextRoot)
  uiThemeWatcher.attach(nextRoot)
  const nextTheme = uiThemeWatcher.getState()
  broadcast(DEFAULT_CANVAS_ID, {
    type: 'ui-theme:updated',
    css: nextTheme.css,
    exists: nextTheme.exists,
    updatedAt: nextTheme.updatedAt,
  })
})

let shuttingDown = false
function shutdown(): void {
  if (shuttingDown) return
  shuttingDown = true
  unsubStoreBroadcast()
  unsubWorkspaceChange()
  sessionManager.close()
  pluginHost.close()
  uiThemeWatcher.close()
  if (headlessBoundsBridge) {
    void headlessBoundsBridge.close().catch(() => {})
    headlessBoundsBridge = null
  }
  localStore.close()
  cleanupRuntimeFile()
  const timer = setTimeout(() => process.exit(0), 1500)
  timer.unref()
  wss.close(() => {
    server.close(() => {
      process.exit(0)
    })
  })
}

process.once('exit', cleanupRuntimeFile)
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)

server.listen({ port: env.PORT, host: env.HOST }, () => {
  const addr = server.address()
  activePort = typeof addr === 'object' && addr !== null ? addr.port : env.PORT
  writeRuntimeFile(localStore.getWorkspaceRoot(), activePort)
  console.log(`⟡ local server      http://${env.HOST}:${activePort}`)
  console.log(`⟡ websocket         ws://127.0.0.1:${activePort}/ws`)
})
