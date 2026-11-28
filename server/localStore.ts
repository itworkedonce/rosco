import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { nanoid } from 'nanoid'
import {
  DesignEngine,
  applyDomPatch,
  checkTokens,
  renderPreviewDocument,
  type TokenLintResult,
} from '../packages/design-engine/src/index.ts'
import type { DesignArtifact, DomPatchOp, DomPatchResult } from '../packages/local-contracts/src/index.ts'
import {
  DEFAULT_THEME,
  MAX_TOKENS,
  MAX_TOKEN_DESCRIPTION,
  MAX_TOKEN_THEMES,
  aliasOf,
  isThemeName,
  isTokenName,
  isTokenType,
  normalizeTokenName,
  normalizeTokenValue,
  renameThemeAttrs,
  sortTokens,
  usesToken,
  type DesignToken,
  type DesignTokenInput,
  type ThemeRename,
  type TokenEdit,
  type TokenResult,
} from '../shared/designTokens.ts'
import { normalizeRotation } from '../shared/frameRotation.ts'
import { byStack, frontOf, type StackWrite } from '../shared/frameStack.ts'
import { normalizePageBackground } from '../shared/pageBackground.ts'
import { canvasPages, copyPageName, framePageId, pageFrames } from '../shared/pages.ts'
import {
  colorFor,
  type Actor,
  type Canvas,
  type CanvasGuide,
  type CanvasMeta,
  type CanvasPageInfo,
  type Frame,
  type ServerMessage,
} from '../shared/types.ts'

export const DEFAULT_WORKSPACE_ID = 'default'
export const DEFAULT_CANVAS_ID = 'default'
export const DEFAULT_PAGE_ID = 'page-1'
const DEFAULT_ACTOR_NAME = 'Local Designer'
const ENGINE_ACTOR: Actor = {
  name: DEFAULT_ACTOR_NAME,
  kind: 'user',
  color: colorFor('local'),
}
const DEFAULT_FRAME_WIDTH = 960
const DEFAULT_FRAME_HEIGHT = 640
const DEFAULT_FRAME_GAP = 80

const FALLBACK_WELCOME_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Welcome — Semantic Canvas</title>
    <style>
      body {
        margin: 0;
        min-height: 100vh;
        display: grid;
        place-items: center;
        padding: 1.5rem;
        background-color: #f8fafc;
        color: #0f172a;
        font-family: ui-sans-serif, system-ui, sans-serif;
      }
      .hero {
        width: min(100%, 48rem);
        display: flex;
        flex-direction: column;
        gap: 1rem;
        padding: 2rem;
        background-color: #ffffff;
        border-radius: 0.75rem;
        box-shadow: 0 4px 12px rgb(15 23 42 / 0.1);
      }
    </style>
  </head>
  <body>
    <main class="hero">
      <h1>Welcome to Semantic Canvas</h1>
      <p>Author pure HTML5 artifacts styled with shared CSS custom properties and inspectable semantic structure.</p>
    </main>
  </body>
</html>`

export interface StoredAsset {
  id: string
  bytes: Buffer
  mime: string
  size: number
}

export interface LiveSelectionNode {
  frameId: string
  selector?: string
  nodeId?: string
  tag?: string
  field?: string
}

export interface LiveSelectionState {
  frameId: string | null
  frameIds: string[]
  nodes: LiveSelectionNode[]
  updatedAt: number
}

export interface CreateFrameInput {
  name?: string
  pageId?: string
  x?: number
  y?: number
  width?: number
  height?: number
  html?: string
  hidden?: boolean
  locked?: boolean
  z?: number
  rotation?: number
}

export interface UpdateFramePatch {
  name?: string
  pageId?: string
  x?: number
  y?: number
  width?: number
  height?: number
  html?: string
  hidden?: boolean
  locked?: boolean
  z?: number
  rotation?: number | null
}

function inlineTokensCss(html: string, tokensCssText: string | null): string {
  if (!tokensCssText) return html
  const styleBlock = `<style data-doop-local-tokens>\n${tokensCssText}\n</style>`
  const linkTagRe = /<link\b[^>]*\bhref=["']\.\.\/tokens\.css["'][^>]*\/?>/i
  if (linkTagRe.test(html)) {
    return html.replace(linkTagRe, styleBlock)
  }
  if (html.includes('href="../tokens.css"') || html.includes("href='../tokens.css'")) {
    return html.replace(/href=["']\.\.\/tokens\.css["']/i, '')
  }
  return html
}

function renameTokenRefs(value: string, from: string, to: string): string {
  const escaped = from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return value.replace(new RegExp(`var\\(\\s*${escaped}(\\s*[,)])`, 'g'), `var(${to}$1`)
}

function remapFrameTargets(html: string, ids: ReadonlyMap<string, string>): string {
  let next = html
  for (const [oldId, newId] of ids) {
    next = next.split(oldId).join(newId)
  }
  return next
}

class LocalStore {
  private workspaceRoot = process.cwd()
  private canvases = new Map<string, Canvas>()
  private frameIndex = new Map<string, string>()
  private assets = new Map<string, StoredAsset>()
  private engine: DesignEngine | null = null
  private engineUnsub: (() => void) | null = null
  private broadcastListeners = new Set<(canvasId: string, msg: ServerMessage) => void>()
  private selection: LiveSelectionState = { frameId: null, frameIds: [], nodes: [], updatedAt: 0 }

  onBroadcast(listener: (canvasId: string, msg: ServerMessage) => void): () => void {
    this.broadcastListeners.add(listener)
    return () => {
      this.broadcastListeners.delete(listener)
    }
  }

  private emitBroadcast(canvasId: string, msg: ServerMessage): void {
    for (const listener of this.broadcastListeners) {
      listener(canvasId, msg)
    }
  }

  init(workspaceRoot: string): void {
    this.close()
    this.workspaceRoot = workspaceRoot
    this.canvases.clear()
    this.frameIndex.clear()
    this.assets.clear()

    const engine = new DesignEngine(workspaceRoot)
    this.engine = engine

    const now = Date.now()
    const artifacts = engine.listArtifacts()
    const frames: Frame[] = []

    for (let i = 0; i < artifacts.length; i++) {
      const artifact = artifacts[i]!
      const entry = engine.getArtifactEntry(artifact.id)
      const frame: Frame = {
        id: artifact.id,
        canvasId: DEFAULT_CANVAS_ID,
        pageId: DEFAULT_PAGE_ID,
        name: artifact.id,
        x: 120 + i * (DEFAULT_FRAME_WIDTH + DEFAULT_FRAME_GAP),
        y: 120,
        width: DEFAULT_FRAME_WIDTH,
        height: DEFAULT_FRAME_HEIGHT,
        html: entry?.html ?? '',
        createdAt: now,
        updatedAt: now,
        updatedBy: DEFAULT_ACTOR_NAME,
      }
      frames.push(frame)
    }

    if (frames.length === 0) {
      const welcomePath = path.join(workspaceRoot, 'design-system', 'artifacts', 'welcome.html')
      const tokensPath = path.join(workspaceRoot, 'design-system', 'tokens.css')
      const rawWelcome = existsSync(welcomePath) ? readFileSync(welcomePath, 'utf8') : FALLBACK_WELCOME_HTML
      const tokensCssText = existsSync(tokensPath) ? readFileSync(tokensPath, 'utf8') : null
      frames.push({
        id: 'welcome',
        canvasId: DEFAULT_CANVAS_ID,
        pageId: DEFAULT_PAGE_ID,
        name: 'welcome',
        x: 120,
        y: 120,
        width: DEFAULT_FRAME_WIDTH,
        height: DEFAULT_FRAME_HEIGHT,
        html: inlineTokensCss(rawWelcome, tokensCssText),
        createdAt: now,
        updatedAt: now,
        updatedBy: DEFAULT_ACTOR_NAME,
      })
    }

    const defaultCanvas: Canvas = {
      id: DEFAULT_CANVAS_ID,
      name: 'Semantic Canvas',
      workspaceId: DEFAULT_WORKSPACE_ID,
      role: 'edit',
      pages: [{ id: DEFAULT_PAGE_ID, name: 'Page 1' }],
      frames,
      guides: [],
      tokens: engine.getTokens(),
      tokenThemes: engine.getTokenThemes(),
      createdAt: now,
      updatedAt: now,
    }

    this.canvases.set(defaultCanvas.id, defaultCanvas)
    for (const frame of frames) {
      this.frameIndex.set(frame.id, defaultCanvas.id)
    }

    this.engineUnsub = engine.subscribe((event) => {
      const canvas = this.canvases.get(DEFAULT_CANVAS_ID)
      if (!canvas) return
      const eventNow = Date.now()

      switch (event.type) {
        case 'artifact:upserted': {
          const existing = canvas.frames.find((f) => f.id === event.artifact.id)
          if (existing) {
            existing.html = event.html
            existing.updatedAt = eventNow
            existing.updatedBy = DEFAULT_ACTOR_NAME
            canvas.updatedAt = eventNow
            this.emitBroadcast(DEFAULT_CANVAS_ID, {
              type: 'frame:updated',
              frame: existing,
              actor: ENGINE_ACTOR,
            })
          } else {
            const z = frontOf(canvas.frames)
            const created: Frame = {
              id: event.artifact.id,
              canvasId: DEFAULT_CANVAS_ID,
              pageId: DEFAULT_PAGE_ID,
              name: event.artifact.id,
              x: 120 + canvas.frames.length * (DEFAULT_FRAME_WIDTH + DEFAULT_FRAME_GAP),
              y: 120,
              width: DEFAULT_FRAME_WIDTH,
              height: DEFAULT_FRAME_HEIGHT,
              html: event.html,
              createdAt: eventNow,
              updatedAt: eventNow,
              updatedBy: DEFAULT_ACTOR_NAME,
              ...(z !== undefined ? { z } : {}),
            }
            canvas.frames.push(created)
            canvas.frames.sort(byStack)
            canvas.updatedAt = eventNow
            this.frameIndex.set(created.id, DEFAULT_CANVAS_ID)
            this.emitBroadcast(DEFAULT_CANVAS_ID, {
              type: 'frame:created',
              frame: created,
              actor: ENGINE_ACTOR,
            })
          }
          break
        }
        case 'artifact:deleted': {
          const idx = canvas.frames.findIndex((f) => f.id === event.artifactId)
          if (idx !== -1) {
            canvas.frames.splice(idx, 1)
            this.frameIndex.delete(event.artifactId)
            canvas.updatedAt = eventNow
            this.emitBroadcast(DEFAULT_CANVAS_ID, {
              type: 'frame:deleted',
              frameId: event.artifactId,
              actor: ENGINE_ACTOR,
            })
          }
          break
        }
        case 'tokens:updated': {
          canvas.tokens = event.tokens
          canvas.tokenThemes = event.tokenThemes
          canvas.updatedAt = eventNow
          this.emitBroadcast(DEFAULT_CANVAS_ID, {
            type: 'tokens',
            tokens: event.tokens,
            themes: event.tokenThemes,
            actor: ENGINE_ACTOR,
          })
          break
        }
        case 'warning': {
          console.warn(`[design-engine] ${event.message}`)
          break
        }
      }
    })

    engine.startWatch()
  }

  close(): void {
    if (this.engineUnsub) {
      this.engineUnsub()
      this.engineUnsub = null
    }
    if (this.engine) {
      this.engine.close()
      this.engine = null
    }
    this.selection = { frameId: null, frameIds: [], nodes: [], updatedAt: 0 }
  }

  listArtifacts(): DesignArtifact[] {
    return this.engine ? this.engine.listArtifacts() : []
  }

  getArtifactDetails(id: string): {
    artifact: DesignArtifact
    html: string
    data?: Record<string, unknown>
    tokens: DesignToken[]
    tokenThemes: string[]
  } | null {
    if (!this.engine) return null
    const entry = this.engine.getArtifactEntry(id)
    if (!entry) return null
    return {
      artifact: entry.artifact,
      html: entry.html,
      ...(entry.data ? { data: entry.data } : {}),
      tokens: this.engine.getTokens(),
      tokenThemes: this.engine.getTokenThemes(),
    }
  }

  upsertArtifactHtml(id: string, html: string): DesignArtifact | null {
    if (!this.engine) return null
    const entry = this.engine.upsertArtifactHtml(id, html)
    if (!entry) return null

    const canvas = this.canvases.get(DEFAULT_CANVAS_ID)
    if (canvas) {
      const now = Date.now()
      const existing = canvas.frames.find((f) => f.id === entry.artifact.id)
      if (existing) {
        existing.html = entry.html
        existing.updatedAt = now
        existing.updatedBy = DEFAULT_ACTOR_NAME
        canvas.updatedAt = now
        this.emitBroadcast(DEFAULT_CANVAS_ID, {
          type: 'frame:updated',
          frame: existing,
          actor: ENGINE_ACTOR,
        })
      } else {
        const z = frontOf(canvas.frames)
        const created: Frame = {
          id: entry.artifact.id,
          canvasId: DEFAULT_CANVAS_ID,
          pageId: DEFAULT_PAGE_ID,
          name: entry.artifact.id,
          x: 120 + canvas.frames.length * (DEFAULT_FRAME_WIDTH + DEFAULT_FRAME_GAP),
          y: 120,
          width: DEFAULT_FRAME_WIDTH,
          height: DEFAULT_FRAME_HEIGHT,
          html: entry.html,
          createdAt: now,
          updatedAt: now,
          updatedBy: DEFAULT_ACTOR_NAME,
          ...(z !== undefined ? { z } : {}),
        }
        canvas.frames.push(created)
        canvas.frames.sort(byStack)
        canvas.updatedAt = now
        this.frameIndex.set(created.id, DEFAULT_CANVAS_ID)
        this.emitBroadcast(DEFAULT_CANVAS_ID, {
          type: 'frame:created',
          frame: created,
          actor: ENGINE_ACTOR,
        })
      }
    }

    return entry.artifact
  }

  getDesignRules(): { path: string; content: string } {
    const rulesPath = path.join(this.workspaceRoot, 'design-system', 'DESIGN.md')
    const content = this.engine
      ? this.engine.getDesignRules()
      : existsSync(rulesPath)
        ? readFileSync(rulesPath, 'utf8')
        : ''
    return { path: rulesPath, content }
  }

  getSelection(): LiveSelectionState {
    return {
      frameId: this.selection.frameId,
      frameIds: [...this.selection.frameIds],
      nodes: this.selection.nodes.map((node) => ({ ...node })),
      updatedAt: this.selection.updatedAt,
    }
  }

  setSelection(input: { frameId?: unknown; frameIds?: unknown; nodes?: unknown }): LiveSelectionState {
    const frameIds = Array.isArray(input.frameIds)
      ? input.frameIds.filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
      : []
    const frameId =
      typeof input.frameId === 'string' && input.frameId.trim().length > 0
        ? input.frameId
        : (frameIds[frameIds.length - 1] ?? null)
    const nodes: LiveSelectionNode[] = []
    if (Array.isArray(input.nodes)) {
      for (const raw of input.nodes) {
        if (typeof raw !== 'object' || raw === null) continue
        const rec = raw as Record<string, unknown>
        if (typeof rec.frameId !== 'string' || !rec.frameId.trim()) continue
        nodes.push({
          frameId: rec.frameId,
          ...(typeof rec.selector === 'string' && rec.selector ? { selector: rec.selector } : {}),
          ...(typeof rec.nodeId === 'string' && rec.nodeId ? { nodeId: rec.nodeId } : {}),
          ...(typeof rec.tag === 'string' && rec.tag ? { tag: rec.tag } : {}),
          ...(typeof rec.field === 'string' && rec.field ? { field: rec.field } : {}),
        })
      }
    }
    this.selection = {
      frameId,
      frameIds,
      nodes,
      updatedAt: Date.now(),
    }
    return this.getSelection()
  }

  getTokensCss(): string {
    return this.engine ? this.engine.getTokensCss() : ''
  }

  renderPreview(frameId: string): string | null {
    const frame = this.getFrame(frameId)
    const entry = this.engine?.getArtifactEntry(frameId)
    const html = frame?.html ?? entry?.html
    if (html === undefined) return null
    if (this.engine) {
      return this.engine.renderPreview(frameId, html)
    }
    return renderPreviewDocument({
      frameId,
      html,
      tokensCss: '',
      components: new Map(),
      includeRuntime: true,
      includeLiveWs: true,
    })
  }

  patchNode(frameId: string, op: DomPatchOp): DomPatchResult {
    const frame = this.getFrame(frameId)
    const entry = this.engine?.getArtifactEntry(frameId)
    if (!frame && !entry) {
      return { ok: false, disposition: 'REFUSED', reason: 'frame not found', updatedFiles: [] }
    }

    if (this.engine && entry) {
      const result = this.engine.patchArtifact(frameId, op)
      if (result.ok) {
        const now = Date.now()
        const canvas = this.canvases.get(DEFAULT_CANVAS_ID)
        if (canvas) {
          for (const updatedPath of result.updatedFiles) {
            const resolved = path.resolve(updatedPath)
            for (const candidate of canvas.frames) {
              const candEntry = this.engine.getArtifactEntry(candidate.id)
              if (candEntry && path.resolve(candEntry.artifact.htmlPath) === resolved) {
                candidate.html = candEntry.html
                candidate.updatedAt = now
                candidate.updatedBy = DEFAULT_ACTOR_NAME
                canvas.updatedAt = now
                this.emitBroadcast(DEFAULT_CANVAS_ID, {
                  type: 'frame:updated',
                  frame: candidate,
                  actor: ENGINE_ACTOR,
                })
              }
            }
          }
        }
      }
      return result
    }

    if (!frame) {
      return { ok: false, disposition: 'REFUSED', reason: 'frame not found', updatedFiles: [] }
    }

    const memArtifact: DesignArtifact = {
      id: frame.id,
      name: frame.name,
      projection: 'web',
      htmlPath: `${frame.id}.html`,
      sha256: '',
    }
    const result = applyDomPatch({
      artifact: memArtifact,
      html: frame.html,
      op,
      writeFile: (_absPath, nextHtml) => {
        frame.html = nextHtml
        frame.updatedAt = Date.now()
        frame.updatedBy = DEFAULT_ACTOR_NAME
      },
    })
    if (result.ok) {
      this.emitBroadcast(frame.canvasId, {
        type: 'frame:updated',
        frame,
        actor: ENGINE_ACTOR,
      })
    }
    return result
  }

  checkTokens(frameId: string): TokenLintResult | null {
    const frame = this.getFrame(frameId)
    if (this.engine) {
      return this.engine.lintArtifact(frameId, frame?.html)
    }
    if (!frame) return null
    return checkTokens({ id: frame.id, projection: 'web' }, frame.html)
  }

  getWorkspaceRoot(): string {
    return this.workspaceRoot
  }

  listCanvases(): CanvasMeta[] {
    return [...this.canvases.values()].map((canvas) => {
      const sorted = sortByStackSafe(canvas.frames)
      const latest = [...canvas.frames].sort((a, b) => b.updatedAt - a.updatedAt)[0] ?? sorted[0]
      return {
        id: canvas.id,
        name: canvas.name,
        workspaceId: canvas.workspaceId ?? DEFAULT_WORKSPACE_ID,
        createdAt: canvas.createdAt,
        updatedAt: canvas.updatedAt,
        frameCount: canvas.frames.length,
        ...(latest ? { previewFrameId: latest.id } : {}),
      }
    })
  }

  getCanvas(id: string): Canvas | undefined {
    return this.canvases.get(id)
  }

  createCanvas(name: string): Canvas {
    const now = Date.now()
    const id = nanoid(10)
    const canvas: Canvas = {
      id,
      name: name.trim() || 'Untitled canvas',
      workspaceId: DEFAULT_WORKSPACE_ID,
      role: 'edit',
      pages: [{ id: DEFAULT_PAGE_ID, name: 'Page 1' }],
      frames: [],
      guides: [],
      tokens: [],
      tokenThemes: [],
      createdAt: now,
      updatedAt: now,
    }
    this.canvases.set(id, canvas)
    return canvas
  }

  renameCanvas(id: string, name: string): Canvas | undefined {
    const canvas = this.canvases.get(id)
    if (!canvas) return undefined
    const clean = name.trim()
    if (!clean) return canvas
    canvas.name = clean
    canvas.updatedAt = Date.now()
    return canvas
  }

  duplicateCanvas(id: string): Canvas | undefined {
    const source = this.canvases.get(id)
    if (!source) return undefined
    const now = Date.now()
    const copyId = nanoid(10)
    const frameIds = new Map(source.frames.map((frame) => [frame.id, nanoid(10)]))
    const frames: Frame[] = source.frames.map((frame) => {
      const newId = frameIds.get(frame.id)!
      return {
        ...frame,
        id: newId,
        canvasId: copyId,
        html: remapFrameTargets(frame.html, frameIds),
        approval: null,
        createdAt: now,
        updatedAt: now,
        updatedBy: DEFAULT_ACTOR_NAME,
      }
    })
    const pages = canvasPages(source).map((page) => {
      const mappedStart = page.startFrameId ? frameIds.get(page.startFrameId) : undefined
      const { startFrameId: _prev, ...rest } = page
      return mappedStart ? { ...rest, startFrameId: mappedStart } : rest
    })
    const copy: Canvas = {
      ...source,
      id: copyId,
      name: `${source.name} copy`,
      pages,
      frames,
      guides: (source.guides ?? []).map((guide) => ({ ...guide, id: nanoid(10) })),
      tokens: (source.tokens ?? []).map((token) => ({
        ...token,
        ...(token.themes ? { themes: { ...token.themes } } : {}),
      })),
      tokenThemes: [...(source.tokenThemes ?? [])],
      createdAt: now,
      updatedAt: now,
    }
    this.canvases.set(copyId, copy)
    for (const frame of frames) this.frameIndex.set(frame.id, copyId)
    return copy
  }

  deleteCanvas(id: string): boolean {
    const existing = this.canvases.get(id)
    if (!existing) return false
    for (const frame of existing.frames) {
      this.frameIndex.delete(frame.id)
    }
    this.canvases.delete(id)
    return true
  }

  getFrame(frameId: string): Frame | undefined {
    const canvasId = this.frameIndex.get(frameId)
    if (!canvasId) return undefined
    return this.canvases.get(canvasId)?.frames.find((frame) => frame.id === frameId)
  }

  createFrame(canvasId: string, input: CreateFrameInput, updatedBy = DEFAULT_ACTOR_NAME): Frame | undefined {
    const canvas = this.canvases.get(canvasId)
    if (!canvas) return undefined
    const pages = canvasPages(canvas)
    const targetPageId = input.pageId && pages.some((page) => page.id === input.pageId) ? input.pageId : pages[0]!.id
    const now = Date.now()
    const existingOnPage = pageFrames(canvas, targetPageId)
    const defaultZ = frontOf(existingOnPage)
    const frame: Frame = {
      id: nanoid(10),
      canvasId,
      pageId: targetPageId,
      name: input.name?.trim() || 'Frame',
      x: typeof input.x === 'number' && Number.isFinite(input.x) ? input.x : 120,
      y: typeof input.y === 'number' && Number.isFinite(input.y) ? input.y : 120,
      width: typeof input.width === 'number' && Number.isFinite(input.width) ? input.width : 640,
      height: typeof input.height === 'number' && Number.isFinite(input.height) ? input.height : 480,
      html: input.html ?? '',
      createdAt: now,
      updatedAt: now,
      updatedBy,
      ...(input.hidden ? { hidden: true } : {}),
      ...(input.locked ? { locked: true } : {}),
      ...(typeof input.z === 'number' && Number.isFinite(input.z)
        ? { z: input.z }
        : defaultZ !== undefined
          ? { z: defaultZ }
          : {}),
      ...(normalizeRotation(input.rotation) !== undefined ? { rotation: normalizeRotation(input.rotation) } : {}),
    }
    canvas.frames.push(frame)
    canvas.frames.sort(byStack)
    canvas.updatedAt = now
    this.frameIndex.set(frame.id, canvasId)
    return frame
  }

  updateFrame(frameId: string, patch: UpdateFramePatch, updatedBy = DEFAULT_ACTOR_NAME): Frame | undefined {
    const canvasId = this.frameIndex.get(frameId)
    if (!canvasId) return undefined
    const canvas = this.canvases.get(canvasId)
    if (!canvas) return undefined
    const frame = canvas.frames.find((candidate) => candidate.id === frameId)
    if (!frame) return undefined

    if (patch.name !== undefined) frame.name = patch.name
    if (patch.pageId !== undefined && canvasPages(canvas).some((p) => p.id === patch.pageId)) {
      frame.pageId = patch.pageId
    }
    if (typeof patch.x === 'number' && Number.isFinite(patch.x)) frame.x = patch.x
    if (typeof patch.y === 'number' && Number.isFinite(patch.y)) frame.y = patch.y
    if (typeof patch.width === 'number' && Number.isFinite(patch.width)) frame.width = patch.width
    if (typeof patch.height === 'number' && Number.isFinite(patch.height)) frame.height = patch.height
    if (patch.html !== undefined) {
      frame.html = patch.html
      if (canvasId === DEFAULT_CANVAS_ID && this.engine?.getArtifact(frameId)) {
        this.engine.writeArtifactHtml(frameId, patch.html)
      }
    }
    if (patch.hidden !== undefined) {
      if (patch.hidden) frame.hidden = true
      else delete frame.hidden
    }
    if (patch.locked !== undefined) {
      if (patch.locked) frame.locked = true
      else delete frame.locked
    }
    if (typeof patch.z === 'number' && Number.isFinite(patch.z)) {
      frame.z = patch.z
      canvas.frames.sort(byStack)
    }
    if (patch.rotation !== undefined) {
      const normalized = normalizeRotation(patch.rotation)
      if (normalized === undefined) delete frame.rotation
      else frame.rotation = normalized
    }

    const now = Date.now()
    frame.updatedAt = now
    frame.updatedBy = updatedBy
    canvas.updatedAt = now
    return frame
  }

  deleteFrame(frameId: string): { canvasId: string; frame: Frame } | undefined {
    const canvasId = this.frameIndex.get(frameId)
    if (!canvasId) return undefined
    const canvas = this.canvases.get(canvasId)
    if (!canvas) return undefined
    const index = canvas.frames.findIndex((frame) => frame.id === frameId)
    if (index === -1) return undefined
    const [removed] = canvas.frames.splice(index, 1)
    this.frameIndex.delete(frameId)
    canvas.updatedAt = Date.now()
    return removed ? { canvasId, frame: removed } : undefined
  }

  setPages(canvasId: string, pages: CanvasPageInfo[]): { pages: CanvasPageInfo[]; dropped: CanvasGuide[] } | undefined {
    const canvas = this.canvases.get(canvasId)
    if (!canvas) return undefined
    const firstId = canvasPages(canvas)[0]!.id
    for (const frame of canvas.frames) {
      if (!frame.pageId) frame.pageId = firstId
    }
    const current = canvasPages(canvas)
    const merged: CanvasPageInfo[] = pages.map((page) => {
      const kept = current.find((candidate) => candidate.id === page.id)
      return {
        id: page.id,
        name: page.name.trim(),
        ...(kept?.startFrameId ? { startFrameId: kept.startFrameId } : {}),
        ...(kept?.background ? { background: kept.background } : {}),
      }
    })
    canvas.pages = merged
    const keptIds = new Set(merged.map((p) => p.id))
    const dropped = (canvas.guides ?? []).filter((guide) => !keptIds.has(guide.pageId))
    if (dropped.length) {
      canvas.guides = (canvas.guides ?? []).filter((guide) => keptIds.has(guide.pageId))
    }
    canvas.updatedAt = Date.now()
    return { pages: merged, dropped }
  }

  setFlowStart(canvasId: string, pageId: string, frameId: string | null): CanvasPageInfo[] | undefined {
    const canvas = this.canvases.get(canvasId)
    if (!canvas) return undefined
    const pages = canvasPages(canvas)
    if (!pages.some((page) => page.id === pageId)) return undefined
    canvas.pages = pages.map((page) => {
      if (page.id !== pageId) return page
      const { startFrameId: _previous, ...rest } = page
      return frameId ? { ...rest, startFrameId: frameId } : rest
    })
    canvas.updatedAt = Date.now()
    return canvas.pages
  }

  setPageBackground(canvasId: string, pageId: string, color: string | null): CanvasPageInfo[] | undefined {
    const canvas = this.canvases.get(canvasId)
    if (!canvas) return undefined
    const pages = canvasPages(canvas)
    if (!pages.some((page) => page.id === pageId)) return undefined
    const background = color === null ? null : normalizePageBackground(color)
    if (color !== null && !background) return undefined
    canvas.pages = pages.map((page) => {
      if (page.id !== pageId) return page
      const { background: _previous, ...rest } = page
      return background ? { ...rest, background } : rest
    })
    canvas.updatedAt = Date.now()
    return canvas.pages
  }

  duplicatePage(
    canvasId: string,
    pageId: string,
  ): { page: CanvasPageInfo; pages: CanvasPageInfo[]; frames: Frame[]; guides: CanvasGuide[] } | undefined {
    const canvas = this.canvases.get(canvasId)
    if (!canvas) return undefined
    const pages = canvasPages(canvas)
    const source = pages.find((page) => page.id === pageId)
    if (!source) return undefined

    const now = Date.now()
    const sourceFrames = pageFrames(canvas, pageId)
    const frameIds = new Map(sourceFrames.map((frame) => [frame.id, nanoid(10)]))
    const start = source.startFrameId ? frameIds.get(source.startFrameId) : undefined
    const page: CanvasPageInfo = {
      id: nanoid(10),
      name: copyPageName(
        source.name,
        pages.map((p) => p.name),
      ),
      ...(start ? { startFrameId: start } : {}),
      ...(source.background ? { background: source.background } : {}),
    }

    const frames: Frame[] = sourceFrames.map((frame) => ({
      ...frame,
      id: frameIds.get(frame.id)!,
      html: remapFrameTargets(frame.html, frameIds),
      pageId: page.id,
      approval: null,
      createdAt: now,
      updatedAt: now,
      updatedBy: DEFAULT_ACTOR_NAME,
    }))
    const guides: CanvasGuide[] = (canvas.guides ?? [])
      .filter((guide) => guide.pageId === pageId)
      .map((guide) => ({ ...guide, id: nanoid(10), pageId: page.id }))

    const nextPages = [...pages]
    nextPages.splice(pages.indexOf(source) + 1, 0, page)
    canvas.pages = nextPages
    canvas.frames.push(...frames)
    canvas.frames.sort(byStack)
    for (const frame of frames) this.frameIndex.set(frame.id, canvasId)
    canvas.guides = [...(canvas.guides ?? []), ...guides]
    canvas.updatedAt = now
    return { page, pages: nextPages, frames, guides }
  }

  putGuide(canvasId: string, guide: CanvasGuide): CanvasGuide | undefined {
    const canvas = this.canvases.get(canvasId)
    if (!canvas) return undefined
    const guides = canvas.guides ?? []
    const exists = guides.some((g) => g.id === guide.id)
    canvas.guides = exists ? guides.map((g) => (g.id === guide.id ? guide : g)) : [...guides, guide]
    return guide
  }

  deleteGuide(canvasId: string, guideId: string): boolean {
    const canvas = this.canvases.get(canvasId)
    if (!canvas?.guides?.some((g) => g.id === guideId)) return false
    canvas.guides = canvas.guides.filter((g) => g.id !== guideId)
    return true
  }

  restackFrames(canvasId: string, writes: readonly StackWrite[]): Frame[] | undefined {
    const canvas = this.canvases.get(canvasId)
    if (!canvas) return undefined
    const now = Date.now()
    const updated: Frame[] = []
    for (const write of writes) {
      const frame = canvas.frames.find((f) => f.id === write.id)
      if (!frame) return undefined
      frame.z = write.z
      frame.updatedAt = now
      frame.updatedBy = DEFAULT_ACTOR_NAME
      updated.push(frame)
    }
    canvas.frames.sort(byStack)
    canvas.updatedAt = now
    return updated
  }

  createTokens(
    canvasId: string,
    inputs: readonly Partial<DesignTokenInput>[],
  ): { results: TokenResult[]; tokens: DesignToken[] } | undefined {
    const canvas = this.canvases.get(canvasId)
    if (!canvas) return undefined
    const current = [...(canvas.tokens ?? [])]
    const themeOrder = [...(canvas.tokenThemes ?? [])]
    const results: TokenResult[] = []
    const now = Date.now()

    for (const raw of inputs) {
      const name = normalizeTokenName(raw.name)
      if (!isTokenName(name)) {
        results.push({ name: name || '?', result: 'error', message: `invalid name “${name}”` })
        continue
      }
      if (!isTokenType(raw.type)) {
        results.push({ name, result: 'error', message: `unknown token type “${String(raw.type)}”` })
        continue
      }
      const value = normalizeTokenValue(raw.value)
      if (value === null) {
        results.push({ name, result: 'error', message: 'invalid value' })
        continue
      }
      if (current.some((t) => t.name === name)) {
        results.push({ name, result: 'error', message: 'token already exists' })
        continue
      }
      if (current.length >= MAX_TOKENS) {
        results.push({ name, result: 'error', message: `limit of ${MAX_TOKENS} tokens reached` })
        continue
      }
      const description =
        typeof raw.description === 'string' && raw.description.trim()
          ? raw.description.trim().slice(0, MAX_TOKEN_DESCRIPTION)
          : undefined
      const themes: Record<string, string> = {}
      if (raw.themes && typeof raw.themes === 'object') {
        for (const [k, v] of Object.entries(raw.themes)) {
          const themeKey = k.trim().toLowerCase()
          const themeVal = normalizeTokenValue(v)
          if (isThemeName(themeKey) && themeVal !== null) {
            themes[themeKey] = themeVal
            if (!themeOrder.includes(themeKey) && themeOrder.length < MAX_TOKEN_THEMES) {
              themeOrder.push(themeKey)
            }
          }
        }
      }

      const token: DesignToken = {
        name,
        type: raw.type,
        value,
        ...(Object.keys(themes).length ? { themes } : {}),
        ...(description ? { description } : {}),
        order: current.length + 1,
        updatedAt: now,
        updatedBy: DEFAULT_ACTOR_NAME,
      }
      current.push(token)
      results.push({ name, result: 'created' })
    }

    canvas.tokens = sortTokens(current)
    canvas.tokenThemes = themeOrder
    canvas.updatedAt = now
    if (canvasId === DEFAULT_CANVAS_ID && this.engine) {
      for (const r of results) {
        if (r.result !== 'created') continue
        const created = canvas.tokens.find((t) => t.name === r.name)
        if (!created) continue
        this.engine.updateToken(created.name, created.value)
        if (created.themes) {
          for (const [themeName, themeVal] of Object.entries(created.themes)) {
            this.engine.updateToken(created.name, themeVal, themeName)
          }
        }
      }
    }
    return { results, tokens: canvas.tokens }
  }

  setToken(
    canvasId: string,
    nameInput: string,
    edit: Omit<TokenEdit, 'name'>,
  ): { result: TokenResult; tokens: DesignToken[] } | undefined {
    const canvas = this.canvases.get(canvasId)
    if (!canvas) return undefined
    const tokens = [...(canvas.tokens ?? [])]
    const themeOrder = [...(canvas.tokenThemes ?? [])]
    const name = normalizeTokenName(nameInput)
    const idx = tokens.findIndex((t) => t.name === name)
    if (idx === -1) {
      return { result: { name: name || '?', result: 'error', message: `no token named “${name}”` }, tokens }
    }
    const existing = tokens[idx]!
    const now = Date.now()

    if (edit.delete) {
      const dependant = tokens.find(
        (t) => aliasOf(t.value) === name || Object.values(t.themes ?? {}).some((v) => aliasOf(v) === name),
      )
      if (dependant) {
        return {
          result: { name, result: 'error', message: `${dependant.name} aliases it` },
          tokens,
        }
      }
      tokens.splice(idx, 1)
      canvas.tokens = sortTokens(tokens)
      canvas.updatedAt = now
      return { result: { name, result: 'deleted' }, tokens: canvas.tokens }
    }

    const type = edit.type === undefined ? existing.type : edit.type
    if (!isTokenType(type)) {
      return { result: { name, result: 'error', message: `unknown token type “${String(edit.type)}”` }, tokens }
    }
    const value = edit.value === undefined ? existing.value : normalizeTokenValue(edit.value)
    if (value === null) {
      return { result: { name, result: 'error', message: 'invalid value' }, tokens }
    }
    let nextName = name
    if (edit.newName !== undefined && normalizeTokenName(edit.newName) !== name) {
      nextName = normalizeTokenName(edit.newName)
      if (!isTokenName(nextName)) {
        return { result: { name, result: 'error', message: `invalid name “${nextName}”` }, tokens }
      }
      if (tokens.some((t) => t.name === nextName)) {
        return { result: { name, result: 'error', message: `a token named ${nextName} already exists` }, tokens }
      }
    }

    const themes: Record<string, string> = { ...(existing.themes ?? {}) }
    if (edit.themes && typeof edit.themes === 'object') {
      for (const [rawKey, rawVal] of Object.entries(edit.themes)) {
        const themeKey = rawKey.trim().toLowerCase()
        if (!isThemeName(themeKey)) continue
        if (rawVal === null) {
          delete themes[themeKey]
        } else {
          const themeVal = normalizeTokenValue(rawVal)
          if (themeVal !== null) {
            themes[themeKey] = themeVal
            if (!themeOrder.includes(themeKey) && themeOrder.length < MAX_TOKEN_THEMES) {
              themeOrder.push(themeKey)
            }
          }
        }
      }
    }

    const updated: DesignToken = {
      name: nextName,
      type,
      value,
      ...(Object.keys(themes).length ? { themes } : {}),
      ...(edit.description !== undefined
        ? edit.description.trim()
          ? { description: edit.description.trim().slice(0, MAX_TOKEN_DESCRIPTION) }
          : {}
        : existing.description
          ? { description: existing.description }
          : {}),
      order: typeof edit.order === 'number' && Number.isFinite(edit.order) ? edit.order : existing.order,
      updatedAt: now,
      updatedBy: DEFAULT_ACTOR_NAME,
    }

    tokens[idx] = updated
    if (nextName !== name) {
      for (const token of tokens) {
        if (token.name === nextName) continue
        if (usesToken(token.value, name)) token.value = renameTokenRefs(token.value, name, nextName)
        if (token.themes) {
          for (const [k, v] of Object.entries(token.themes)) {
            if (usesToken(v, name)) token.themes[k] = renameTokenRefs(v, name, nextName)
          }
        }
      }
    }

    canvas.tokens = sortTokens(tokens)
    canvas.tokenThemes = themeOrder
    canvas.updatedAt = now
    if (canvasId === DEFAULT_CANVAS_ID && this.engine) {
      this.engine.updateToken(updated.name, updated.value)
      if (updated.themes) {
        for (const [themeName, themeVal] of Object.entries(updated.themes)) {
          this.engine.updateToken(updated.name, themeVal, themeName)
        }
      }
    }
    return { result: { name: nextName, result: 'updated' }, tokens: canvas.tokens }
  }

  setTokenThemes(
    canvasId: string,
    themesInput: readonly string[],
    renames: readonly ThemeRename[] = [],
  ): { themes: string[]; tokens: DesignToken[] } | undefined {
    const canvas = this.canvases.get(canvasId)
    if (!canvas) return undefined
    const tokens = [...(canvas.tokens ?? [])]

    for (const move of renames) {
      const from = move.from.trim().toLowerCase()
      const to = move.to.trim().toLowerCase()
      if (!from || !isThemeName(to) || from === to || to === DEFAULT_THEME) continue
      for (const token of tokens) {
        if (token.themes && from in token.themes) {
          token.themes[to] = token.themes[from]!
          delete token.themes[from]
        }
      }
      for (const frame of canvas.frames) {
        frame.html = renameThemeAttrs(frame.html, from, to)
      }
    }

    const cleanThemes: string[] = []
    for (const raw of themesInput) {
      const theme = raw.trim().toLowerCase()
      if (isThemeName(theme) && !cleanThemes.includes(theme)) cleanThemes.push(theme)
    }
    const trimmed = cleanThemes.slice(0, MAX_TOKEN_THEMES)
    const allowed = new Set(trimmed)
    for (const token of tokens) {
      if (!token.themes) continue
      for (const key of Object.keys(token.themes)) {
        if (!allowed.has(key)) delete token.themes[key]
      }
    }

    canvas.tokenThemes = trimmed
    canvas.tokens = sortTokens(tokens)
    canvas.updatedAt = Date.now()
    return { themes: trimmed, tokens: canvas.tokens }
  }

  deleteToken(canvasId: string, nameInput: string): { ok: boolean; tokens: DesignToken[] } | undefined {
    const out = this.setToken(canvasId, nameInput, { delete: true })
    if (!out) return undefined
    return { ok: out.result.result === 'deleted', tokens: out.tokens }
  }

  saveAsset(bytes: Buffer, mime: string): StoredAsset {
    const id = nanoid(12)
    const asset: StoredAsset = { id, bytes, mime, size: bytes.length }
    this.assets.set(id, asset)
    return asset
  }

  getAsset(id: string): StoredAsset | undefined {
    const bare = id.includes('.') ? id.slice(0, id.indexOf('.')) : id
    return this.assets.get(bare)
  }
}

function sortByStackSafe(frames: readonly Frame[]): Frame[] {
  return [...frames].sort(byStack)
}

export const localStore = new LocalStore()
export { framePageId }
