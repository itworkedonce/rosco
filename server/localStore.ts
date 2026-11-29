import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import path from 'node:path'
import { nanoid } from 'nanoid'
import { stringify as yamlStringify } from 'yaml'
import {
  AiUndoRingBuffer,
  DEFAULT_UI_DEBOUNCE_MS,
  DebouncedHashGuardedWriter,
  DesignEngine,
  STARTER_ARTIFACT_HTML,
  applyDomPatch,
  artifactBaseName,
  checkTokens,
  findSiblingHtmlFiles,
  flushFileToDisk,
  initializeStarterWorkspace,
  inspectWorkspaceReadiness,
  renderPreviewDocument,
  type DebouncedWriteResult,
  type TokenLintResult,
} from '../packages/design-engine/src/index.ts'
import type {
  BatchPatchOperation,
  BatchPatchResult,
  DesignArtifact,
  DomPatchOp,
  DomPatchResult,
} from '../packages/local-contracts/src/index.ts'
import { withWireComponents } from '../shared/components.ts'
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
  type AiUndoState,
  type Canvas,
  type CanvasGuide,
  type CanvasMeta,
  type CanvasPageInfo,
  type Frame,
  type MissingTokenReference,
  type ServerMessage,
  type TokenDiffReport,
  type TokenGardenReport,
  type WorkspaceInfo,
} from '../shared/types.ts'
import { readWorkspaceRegistry, recordRecentWorkspace } from './workspaceRegistry.ts'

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
  private registryPathOverride = ''
  private canvases = new Map<string, Canvas>()
  private frameIndex = new Map<string, string>()
  private assets = new Map<string, StoredAsset>()
  private engine: DesignEngine | null = null
  private engineUnsub: (() => void) | null = null
  private broadcastListeners = new Set<(canvasId: string, msg: ServerMessage) => void>()
  private workspaceChangeListeners = new Set<(workspaceRoot: string) => void>()
  private selection: LiveSelectionState = { frameId: null, frameIds: [], nodes: [], updatedAt: 0 }
  private aiUndo = new AiUndoRingBuffer(20)
  private debouncedWriter: DebouncedHashGuardedWriter | null = null

  onBroadcast(listener: (canvasId: string, msg: ServerMessage) => void): () => void {
    this.broadcastListeners.add(listener)
    return () => {
      this.broadcastListeners.delete(listener)
    }
  }

  onWorkspaceChange(listener: (workspaceRoot: string) => void): () => void {
    this.workspaceChangeListeners.add(listener)
    return () => {
      this.workspaceChangeListeners.delete(listener)
    }
  }

  setRegistryPathOverride(overridePath: string): void {
    this.registryPathOverride = overridePath.trim()
  }

  private emitBroadcast(canvasId: string, msg: ServerMessage): void {
    for (const listener of this.broadcastListeners) {
      listener(canvasId, msg)
    }
  }

  private broadcastAiUndo(): void {
    this.emitBroadcast(DEFAULT_CANVAS_ID, {
      type: 'ai:undo-state',
      aiUndo: this.getAiUndoState(),
    })
  }

  init(workspaceRoot: string): void {
    this.close()
    const resolvedRoot = path.resolve(workspaceRoot)
    this.workspaceRoot = resolvedRoot

    const engine = new DesignEngine(resolvedRoot)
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

    recordRecentWorkspace(resolvedRoot, this.registryPathOverride)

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
    this.debouncedWriter = new DebouncedHashGuardedWriter({
      debounceMs: DEFAULT_UI_DEBOUNCE_MS,
      recordSelfWrite: (absPath, content) => {
        this.engine?.recordSelfWrite(absPath, content)
      },
      onConflict: (detail) => {
        this.emitBroadcast(DEFAULT_CANVAS_ID, {
          type: 'write:conflict',
          target: detail.target,
          id: detail.id,
          reason: detail.reason,
          diskHash: detail.diskHash,
          expectedHash: detail.expectedHash,
        })
      },
    })
  }

  close(): void {
    if (this.debouncedWriter) {
      this.debouncedWriter.close()
      this.debouncedWriter = null
    }
    if (this.engineUnsub) {
      this.engineUnsub()
      this.engineUnsub = null
    }
    if (this.engine) {
      this.engine.close()
      this.engine = null
    }
    this.canvases.clear()
    this.frameIndex.clear()
    this.assets.clear()
    this.aiUndo.clear()
    this.selection = { frameId: null, frameIds: [], nodes: [], updatedAt: 0 }
  }

  getWorkspaceInfo(): WorkspaceInfo {
    const recent = readWorkspaceRegistry(this.registryPathOverride).recent
    return {
      workspaceRoot: this.workspaceRoot,
      name: path.basename(this.workspaceRoot) || this.workspaceRoot,
      readiness: inspectWorkspaceReadiness(this.workspaceRoot),
      recent,
    }
  }

  getAiUndoState(): AiUndoState {
    return this.aiUndo.getState()
  }

  getEchoSuppressedCount(): number {
    return this.engine ? this.engine.getEchoSuppressedCount() : 0
  }

  snapshotBaseTokens(): void {
    this.engine?.snapshotBaseTokens()
  }

  getTokenDiff(): TokenDiffReport {
    if (!this.engine) {
      return {
        added: [],
        edited: [],
        removed: [],
        unused: [],
        summary: 'Tokens: +0 new · 0 edited',
        baselineTokens: [],
        sessionOverrideCss: '',
      }
    }
    return this.engine.getTokenDiff()
  }

  setSessionOverrideCss(css: string): { sessionOverrideCss: string; diff: TokenDiffReport } {
    if (!this.engine) {
      return {
        sessionOverrideCss: css,
        diff: this.getTokenDiff(),
      }
    }
    this.engine.setSessionOverrideCss(css)
    const diff = this.engine.getTokenDiff()
    const canvas = this.canvases.get(DEFAULT_CANVAS_ID)
    if (canvas) {
      this.emitBroadcast(DEFAULT_CANVAS_ID, {
        type: 'tokens',
        tokens: canvas.tokens ?? [],
        themes: canvas.tokenThemes ?? [],
        actor: ENGINE_ACTOR,
      })
    }
    return { sessionOverrideCss: css, diff }
  }

  findMissingTokens(): MissingTokenReference[] {
    return this.engine ? this.engine.findMissingTokens() : []
  }

  gardenTokens(): TokenGardenReport {
    if (!this.engine) {
      return { duplicates: [], unused: [], totalTokens: 0 }
    }
    return this.engine.gardenTokens()
  }

  async resolveMissingTokensBulk(
    replacements: Readonly<Record<string, string>>,
    intent = 'Resolve missing design tokens',
  ): Promise<{
    ok: boolean
    updatedFiles: string[]
    changedArtifacts: string[]
    aiUndo: AiUndoState
    missing: MissingTokenReference[]
  }> {
    if (!this.engine) {
      return { ok: false, updatedFiles: [], changedArtifacts: [], aiUndo: this.getAiUndoState(), missing: [] }
    }

    const beforeMap = new Map<string, string | null>()
    for (const artifact of this.engine.listArtifacts()) {
      const entry = this.engine.getArtifactEntry(artifact.id)
      if (entry) {
        beforeMap.set(path.resolve(artifact.htmlPath), entry.html)
      }
    }

    const { updatedFiles, changedArtifacts, flushPromise } = this.engine.resolveMissingTokensBulkImmediate(replacements)
    if (updatedFiles.length > 0) {
      const snapshotFiles = new Map<string, string | null>()
      for (const filePath of updatedFiles) {
        const resolved = path.resolve(filePath)
        snapshotFiles.set(resolved, beforeMap.get(resolved) ?? null)
      }
      this.aiUndo.push(intent.trim() || 'Resolve missing design tokens', snapshotFiles)
      this.broadcastAiUndo()

      for (const changed of changedArtifacts) {
        this.syncFrameInCanvas(changed.artifactId, changed.html)
      }
    }

    await flushPromise
    return {
      ok: true,
      updatedFiles,
      changedArtifacts: changedArtifacts.map((c) => c.artifactId),
      aiUndo: this.getAiUndoState(),
      missing: this.engine.findMissingTokens(),
    }
  }

  reloadActiveWorkspaceInPlace(): {
    workspace: WorkspaceInfo
    canvas: Canvas
    aiUndo: AiUndoState
  } {
    this.init(this.workspaceRoot)
    const canvas = this.canvases.get(DEFAULT_CANVAS_ID)!
    const workspace = this.getWorkspaceInfo()
    const aiUndo = this.getAiUndoState()
    const loadedPageIds = canvasPages(canvas).map((page) => page.id)

    this.emitBroadcast(DEFAULT_CANVAS_ID, {
      type: 'workspace:switched',
      canvas: withWireComponents(canvas),
      loadedPageIds,
      workspace,
      aiUndo,
    })

    return { workspace, canvas, aiUndo }
  }

  switchWorkspace(targetPath: string): {
    workspace: WorkspaceInfo
    canvas: Canvas
    aiUndo: AiUndoState
  } {
    const clean = targetPath.trim()
    if (!clean) {
      throw new Error('Workspace path must not be empty.')
    }
    const resolved = path.resolve(clean)
    if (!existsSync(resolved) || !statSync(resolved).isDirectory()) {
      throw new Error(`Workspace directory does not exist: ${resolved}`)
    }

    this.init(resolved)
    for (const listener of this.workspaceChangeListeners) {
      listener(resolved)
    }

    const canvas = this.canvases.get(DEFAULT_CANVAS_ID)!
    const workspace = this.getWorkspaceInfo()
    const aiUndo = this.getAiUndoState()
    const loadedPageIds = canvasPages(canvas).map((page) => page.id)

    this.emitBroadcast(DEFAULT_CANVAS_ID, {
      type: 'workspace:switched',
      canvas: withWireComponents(canvas),
      loadedPageIds,
      workspace,
      aiUndo,
    })

    return { workspace, canvas, aiUndo }
  }

  initializeStarter(): {
    createdFiles: string[]
    workspace: WorkspaceInfo
    canvas: Canvas
    aiUndo: AiUndoState
  } {
    const { createdFiles } = initializeStarterWorkspace(this.workspaceRoot)
    this.init(this.workspaceRoot)

    const canvas = this.canvases.get(DEFAULT_CANVAS_ID)!
    const workspace = this.getWorkspaceInfo()
    const aiUndo = this.getAiUndoState()
    const loadedPageIds = canvasPages(canvas).map((page) => page.id)

    this.emitBroadcast(DEFAULT_CANVAS_ID, {
      type: 'workspace:switched',
      canvas: withWireComponents(canvas),
      loadedPageIds,
      workspace,
      aiUndo,
    })

    return { createdFiles, workspace, canvas, aiUndo }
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

  async upsertArtifactHtmlAsync(id: string, html: string, intent?: string): Promise<DesignArtifact | null> {
    if (!this.engine) return null
    const info = artifactBaseName(`${id}.html`)
    if (!info || info.id !== id) return null

    const htmlPath = path.join(this.engine.artifactsDir, `${id}.html`)
    if (intent && intent.trim()) {
      this.aiUndo.captureBeforePaths(intent, [htmlPath], (resolvedPath) => {
        if (resolvedPath === path.resolve(htmlPath)) {
          return this.engine?.getArtifactEntry(id)?.html
        }
        return undefined
      })
    }

    const updated = this.engine.upsertArtifactHtmlImmediate(id, html)
    if (!updated) return null

    this.syncFrameInCanvas(updated.entry.artifact.id, updated.entry.html)
    if (intent && intent.trim()) {
      this.broadcastAiUndo()
    }
    await updated.flushPromise
    return updated.entry.artifact
  }

  private syncFrameInCanvas(frameId: string, html: string): void {
    const canvas = this.canvases.get(DEFAULT_CANVAS_ID)
    if (!canvas) return
    const now = Date.now()
    const existing = canvas.frames.find((f) => f.id === frameId)
    if (existing) {
      existing.html = html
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
        id: frameId,
        canvasId: DEFAULT_CANVAS_ID,
        pageId: DEFAULT_PAGE_ID,
        name: frameId,
        x: 120 + canvas.frames.length * (DEFAULT_FRAME_WIDTH + DEFAULT_FRAME_GAP),
        y: 120,
        width: DEFAULT_FRAME_WIDTH,
        height: DEFAULT_FRAME_HEIGHT,
        html,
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

  async promoteArtifactsAsync(params: {
    sourceId?: string
    name?: string
    projections?: Array<'web' | 'slides' | 'spec'>
    data?: Record<string, unknown>
    htmlByProjection?: Partial<Record<'web' | 'slides' | 'spec', string>>
    intent?: string
  }): Promise<{
    name: string
    dataPath?: string
    artifacts: DesignArtifact[]
    updatedFiles: string[]
    lintReports: Array<{ artifactId: string } & TokenLintResult>
    aiUndo: AiUndoState
  }> {
    if (!this.engine) {
      throw new Error('Design engine is not initialized.')
    }
    const baseName =
      params.name?.trim() || (params.sourceId ? artifactBaseName(`${params.sourceId}.html`)?.baseName : undefined)
    if (!baseName) {
      throw new Error('promote requires "name" or a valid "sourceId".')
    }
    const projections: Array<'web' | 'slides' | 'spec'> =
      params.projections && params.projections.length > 0 ? params.projections : ['web', 'slides']

    const artifactsDir = this.engine.artifactsDir
    mkdirSync(artifactsDir, { recursive: true })
    const dataPath = path.join(artifactsDir, `${baseName}.data.yaml`)
    const targetPaths: string[] = projections.map((p) => path.join(artifactsDir, `${baseName}.${p}.html`))
    if (params.data !== undefined) {
      targetPaths.unshift(dataPath)
    }

    if (params.intent && params.intent.trim()) {
      this.aiUndo.captureBeforePaths(params.intent, targetPaths)
    }

    const flushes: Promise<void>[] = []
    const updatedFiles: string[] = []
    let resolvedDataPath: string | undefined = existsSync(dataPath) ? dataPath : undefined

    if (params.data !== undefined) {
      const yamlText = yamlStringify(params.data)
      await this.engine.writeFileImmediate(dataPath, yamlText)
      updatedFiles.push(dataPath)
      resolvedDataPath = dataPath
    }

    const sourceHtml = params.sourceId ? this.engine.getArtifactEntry(params.sourceId)?.html : undefined
    const artifacts: DesignArtifact[] = []
    const lintReports: Array<{ artifactId: string } & TokenLintResult> = []

    for (const proj of projections) {
      const artifactId = `${baseName}.${proj}`
      const html = params.htmlByProjection?.[proj] ?? sourceHtml ?? STARTER_ARTIFACT_HTML
      const updated = this.engine.upsertArtifactHtmlImmediate(artifactId, html)
      if (!updated) {
        throw new Error(`Invalid projection artifact id "${artifactId}".`)
      }
      this.syncFrameInCanvas(updated.entry.artifact.id, updated.entry.html)
      artifacts.push(updated.entry.artifact)
      updatedFiles.push(updated.entry.artifact.htmlPath)
      lintReports.push({
        artifactId,
        ...checkTokens(updated.entry.artifact, updated.entry.html, this.engine.getTokensCss()),
      })
      flushes.push(updated.flushPromise)
    }

    if (params.intent && params.intent.trim()) {
      this.broadcastAiUndo()
    }
    await Promise.all(flushes)

    return {
      name: baseName,
      ...(resolvedDataPath ? { dataPath: resolvedDataPath } : {}),
      artifacts,
      updatedFiles,
      lintReports,
      aiUndo: this.getAiUndoState(),
    }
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

  async patchNodeAsync(frameId: string, op: DomPatchOp, intent?: string): Promise<DomPatchResult> {
    const frame = this.getFrame(frameId)
    const entry = this.engine?.getArtifactEntry(frameId)
    if (!frame && !entry) {
      return { ok: false, disposition: 'REFUSED', reason: 'frame not found', updatedFiles: [] }
    }

    if (this.engine && entry) {
      const candidatePaths = [
        entry.artifact.htmlPath,
        ...findSiblingHtmlFiles(this.engine.artifactsDir, entry.artifact.name),
        path.join(this.engine.artifactsDir, `${entry.artifact.name}.data.yaml`),
      ]
      const beforeMap = new Map<string, string | null>()
      if (intent && intent.trim()) {
        for (const candidatePath of candidatePaths) {
          const resolved = path.resolve(candidatePath)
          if (beforeMap.has(resolved)) continue
          beforeMap.set(resolved, existsSync(resolved) ? readFileSync(resolved, 'utf8') : null)
        }
      }

      const { result, flushPromise } = this.engine.patchArtifactImmediate(frameId, op)
      if (result.ok) {
        if (intent && intent.trim()) {
          const updatedSet = new Set(result.updatedFiles.map((f) => path.resolve(f)))
          const touchedMap = new Map<string, string | null>()
          for (const resolved of updatedSet) {
            touchedMap.set(
              resolved,
              beforeMap.has(resolved)
                ? beforeMap.get(resolved)!
                : existsSync(resolved)
                  ? readFileSync(resolved, 'utf8')
                  : null,
            )
          }
          if (touchedMap.size > 0) {
            this.aiUndo.push(intent, touchedMap)
            this.broadcastAiUndo()
          }
        }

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
      await flushPromise
      return result
    }

    return this.patchNode(frameId, op)
  }

  async batchPatchAsync(
    frameId: string,
    operations: readonly BatchPatchOperation[],
    intent: string,
  ): Promise<BatchPatchResult> {
    const entry = this.engine?.getArtifactEntry(frameId)
    if (!this.engine || !entry) {
      return {
        ok: false,
        disposition: 'REFUSED',
        appliedCount: 0,
        failedIndex: 0,
        reason: `Artifact "${frameId}" not found.`,
        updatedFiles: [],
      }
    }

    const candidatePaths = [
      entry.artifact.htmlPath,
      ...findSiblingHtmlFiles(this.engine.artifactsDir, entry.artifact.name),
      path.join(this.engine.artifactsDir, `${entry.artifact.name}.data.yaml`),
    ]
    const beforeMap = new Map<string, string | null>()
    for (const candidatePath of candidatePaths) {
      const resolved = path.resolve(candidatePath)
      if (beforeMap.has(resolved)) continue
      beforeMap.set(resolved, existsSync(resolved) ? readFileSync(resolved, 'utf8') : null)
    }

    const { result, flushPromise } = this.engine.batchPatchArtifactImmediate(frameId, operations)
    if (result.ok) {
      const cleanIntent = intent.trim()
      if (cleanIntent) {
        const updatedSet = new Set(result.updatedFiles.map((f) => path.resolve(f)))
        const touchedMap = new Map<string, string | null>()
        for (const resolved of updatedSet) {
          touchedMap.set(
            resolved,
            beforeMap.has(resolved)
              ? beforeMap.get(resolved)!
              : existsSync(resolved)
                ? readFileSync(resolved, 'utf8')
                : null,
          )
        }
        if (touchedMap.size > 0) {
          this.aiUndo.push(cleanIntent, touchedMap)
          this.broadcastAiUndo()
        }
      }

      const now = Date.now()
      const canvas = this.canvases.get(DEFAULT_CANVAS_ID)
      if (canvas) {
        const broadcastedFrames = new Set<string>()
        for (const updatedPath of result.updatedFiles) {
          const resolved = path.resolve(updatedPath)
          for (const candidate of canvas.frames) {
            if (broadcastedFrames.has(candidate.id)) continue
            const candEntry = this.engine.getArtifactEntry(candidate.id)
            if (candEntry && path.resolve(candEntry.artifact.htmlPath) === resolved) {
              candidate.html = candEntry.html
              candidate.updatedAt = now
              candidate.updatedBy = DEFAULT_ACTOR_NAME
              canvas.updatedAt = now
              broadcastedFrames.add(candidate.id)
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

    await flushPromise
    return result
  }

  async uiEditFrame(
    frameId: string,
    input: UpdateFramePatch & { baseHash?: string | null; flush?: boolean },
  ): Promise<{ ok: boolean; frame?: Frame; write?: DebouncedWriteResult; error?: string }> {
    const canvasId = this.frameIndex.get(frameId)
    if (!canvasId) return { ok: false, error: 'frame not found' }
    const canvas = this.canvases.get(canvasId)
    if (!canvas) return { ok: false, error: 'canvas not found' }
    const frame = canvas.frames.find((candidate) => candidate.id === frameId)
    if (!frame) return { ok: false, error: 'frame not found' }

    const now = Date.now()
    if (input.name !== undefined) frame.name = input.name
    if (typeof input.x === 'number' && Number.isFinite(input.x)) frame.x = input.x
    if (typeof input.y === 'number' && Number.isFinite(input.y)) frame.y = input.y
    if (typeof input.width === 'number' && Number.isFinite(input.width)) frame.width = input.width
    if (typeof input.height === 'number' && Number.isFinite(input.height)) frame.height = input.height
    if (input.html !== undefined) {
      frame.html = input.html
      if (canvasId === DEFAULT_CANVAS_ID && this.engine) {
        const entry = this.engine.getArtifactEntry(frameId)
        if (entry) {
          entry.html = input.html
          this.engine.getTokenUsageIndex().updateArtifact(frameId, input.html)
        }
      }
    }
    frame.updatedAt = now
    frame.updatedBy = DEFAULT_ACTOR_NAME
    canvas.updatedAt = now

    this.emitBroadcast(canvasId, {
      type: 'frame:updated',
      frame,
      actor: ENGINE_ACTOR,
    })

    if (input.html !== undefined && canvasId === DEFAULT_CANVAS_ID && this.engine && this.debouncedWriter) {
      const entry = this.engine.getArtifactEntry(frameId)
      if (entry) {
        const write = await this.debouncedWriter.schedule({
          key: `frame:${frameId}`,
          absPath: entry.artifact.htmlPath,
          content: input.html,
          baseHash: input.baseHash,
          target: 'frame',
          id: frameId,
          flush: input.flush,
        })
        return { ok: write.ok, frame, write }
      }
    }

    return { ok: true, frame }
  }

  async uiEditToken(
    canvasId: string,
    input: { name: string; value: string; theme?: string; baseHash?: string | null; flush?: boolean },
  ): Promise<{ ok: boolean; tokens?: DesignToken[]; write?: DebouncedWriteResult; error?: string }> {
    const out = this.applySetToken(
      canvasId,
      input.name,
      input.theme ? { themes: { [input.theme]: input.value } } : { value: input.value },
      false,
    )
    if (!out) return { ok: false, error: 'canvas not found' }
    if (out.result.result === 'error') {
      return { ok: false, error: out.result.message }
    }
    const canvas = this.canvases.get(canvasId)
    this.emitBroadcast(canvasId, {
      type: 'tokens',
      tokens: out.tokens,
      themes: canvas?.tokenThemes ?? [],
      actor: ENGINE_ACTOR,
    })

    if (canvasId === DEFAULT_CANVAS_ID && this.engine && this.debouncedWriter && out.cssChanged) {
      const write = await this.debouncedWriter.schedule({
        key: `tokens:${canvasId}`,
        absPath: this.engine.tokensCssPath,
        content: this.engine.getTokensCss(),
        baseHash: input.baseHash,
        target: 'tokens',
        id: input.name,
        flush: input.flush,
      })
      return { ok: write.ok, tokens: out.tokens, write }
    }

    return { ok: true, tokens: out.tokens }
  }

  async undoLastAiEdit(): Promise<{
    ok: boolean
    revertedIntent?: string
    revertedFiles: string[]
    durationMs: number
    aiUndo: AiUndoState
    error?: string
  }> {
    const snapshot = this.aiUndo.pop()
    if (!snapshot) {
      return {
        ok: false,
        revertedFiles: [],
        durationMs: 0,
        aiUndo: this.getAiUndoState(),
        error: 'No AI edits to revert.',
      }
    }

    const t0 = performance.now()
    const now = Date.now()
    const canvas = this.canvases.get(DEFAULT_CANVAS_ID)
    const revertedFiles: string[] = []
    const flushes: Promise<void>[] = []
    let tokensChanged = false
    const updatedFrames = new Set<string>()
    const deletedFrames = new Set<string>()

    for (const [absPath, beforeContent] of snapshot.files) {
      revertedFiles.push(absPath)
      if (this.engine) {
        const info = this.engine.reloadFromDiskFile(absPath, beforeContent)
        if (info.kind === 'tokens') tokensChanged = true
        if (info.kind === 'artifact' && info.artifactId) {
          if (info.deleted) deletedFrames.add(info.artifactId)
          else updatedFrames.add(info.artifactId)
        }
      }

      if (beforeContent === null) {
        this.engine?.recordSelfDelete(absPath)
        flushes.push(
          Promise.resolve().then(() => {
            rmSync(absPath, { force: true })
          }),
        )
      } else {
        this.engine?.recordSelfWrite(absPath, beforeContent)
        flushes.push(flushFileToDisk(absPath, beforeContent))
      }
    }

    if (canvas && this.engine) {
      if (tokensChanged) {
        canvas.tokens = this.engine.getTokens()
        canvas.tokenThemes = this.engine.getTokenThemes()
        canvas.updatedAt = now
        this.emitBroadcast(DEFAULT_CANVAS_ID, {
          type: 'tokens',
          tokens: canvas.tokens,
          themes: canvas.tokenThemes,
          actor: ENGINE_ACTOR,
        })
      }

      for (const frameId of deletedFrames) {
        const idx = canvas.frames.findIndex((f) => f.id === frameId)
        if (idx !== -1) {
          canvas.frames.splice(idx, 1)
          this.frameIndex.delete(frameId)
          canvas.updatedAt = now
          this.emitBroadcast(DEFAULT_CANVAS_ID, {
            type: 'frame:deleted',
            frameId,
            actor: ENGINE_ACTOR,
          })
        }
      }

      for (const frameId of updatedFrames) {
        const entry = this.engine.getArtifactEntry(frameId)
        if (!entry) continue
        this.syncFrameInCanvas(frameId, entry.html)
      }
    }

    this.broadcastAiUndo()
    const durationMs = Number((performance.now() - t0).toFixed(3))
    await Promise.all(flushes)

    return {
      ok: true,
      revertedIntent: snapshot.intent,
      revertedFiles,
      durationMs,
      aiUndo: this.getAiUndoState(),
    }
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

  private applyCreateTokens(
    canvasId: string,
    inputs: readonly Partial<DesignTokenInput>[],
    syncWrite: boolean,
  ): { results: TokenResult[]; tokens: DesignToken[]; cssChanged: boolean } | undefined {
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
    let cssChanged = false
    if (canvasId === DEFAULT_CANVAS_ID && this.engine) {
      for (const r of results) {
        if (r.result !== 'created') continue
        const created = canvas.tokens.find((t) => t.name === r.name)
        if (!created) continue
        this.engine.stageToken(created.name, created.value)
        cssChanged = true
        if (created.themes) {
          for (const [themeName, themeVal] of Object.entries(created.themes)) {
            this.engine.stageToken(created.name, themeVal, themeName)
          }
        }
      }
      if (cssChanged && syncWrite) {
        this.engine.writeFileSafe(this.engine.tokensCssPath, this.engine.getTokensCss())
      }
    }
    return { results, tokens: canvas.tokens, cssChanged }
  }

  createTokens(
    canvasId: string,
    inputs: readonly Partial<DesignTokenInput>[],
  ): { results: TokenResult[]; tokens: DesignToken[] } | undefined {
    const out = this.applyCreateTokens(canvasId, inputs, true)
    if (!out) return undefined
    return { results: out.results, tokens: out.tokens }
  }

  async createTokensAsync(
    canvasId: string,
    inputs: readonly Partial<DesignTokenInput>[],
    intent?: string,
  ): Promise<{ results: TokenResult[]; tokens: DesignToken[] } | undefined> {
    const beforeCss =
      canvasId === DEFAULT_CANVAS_ID && this.engine
        ? existsSync(this.engine.tokensCssPath)
          ? readFileSync(this.engine.tokensCssPath, 'utf8')
          : null
        : null
    const out = this.applyCreateTokens(canvasId, inputs, false)
    if (!out) return undefined
    if (canvasId === DEFAULT_CANVAS_ID && this.engine && out.cssChanged) {
      if (intent && intent.trim()) {
        const snapshotMap = new Map<string, string | null>([[this.engine.tokensCssPath, beforeCss]])
        this.aiUndo.push(intent, snapshotMap)
        this.broadcastAiUndo()
      }
      await this.engine.writeFileImmediate(this.engine.tokensCssPath, this.engine.getTokensCss())
    }
    return { results: out.results, tokens: out.tokens }
  }

  private applySetToken(
    canvasId: string,
    nameInput: string,
    edit: Omit<TokenEdit, 'name'>,
    syncWrite: boolean,
  ): { result: TokenResult; tokens: DesignToken[]; cssChanged: boolean } | undefined {
    const canvas = this.canvases.get(canvasId)
    if (!canvas) return undefined
    const tokens = [...(canvas.tokens ?? [])]
    const themeOrder = [...(canvas.tokenThemes ?? [])]
    const name = normalizeTokenName(nameInput)
    const idx = tokens.findIndex((t) => t.name === name)
    if (idx === -1) {
      return {
        result: { name: name || '?', result: 'error', message: `no token named “${name}”` },
        tokens,
        cssChanged: false,
      }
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
          cssChanged: false,
        }
      }
      tokens.splice(idx, 1)
      canvas.tokens = sortTokens(tokens)
      canvas.updatedAt = now
      return { result: { name, result: 'deleted' }, tokens: canvas.tokens, cssChanged: false }
    }

    const type = edit.type === undefined ? existing.type : edit.type
    if (!isTokenType(type)) {
      return {
        result: { name, result: 'error', message: `unknown token type “${String(edit.type)}”` },
        tokens,
        cssChanged: false,
      }
    }
    const value = edit.value === undefined ? existing.value : normalizeTokenValue(edit.value)
    if (value === null) {
      return { result: { name, result: 'error', message: 'invalid value' }, tokens, cssChanged: false }
    }
    let nextName = name
    if (edit.newName !== undefined && normalizeTokenName(edit.newName) !== name) {
      nextName = normalizeTokenName(edit.newName)
      if (!isTokenName(nextName)) {
        return { result: { name, result: 'error', message: `invalid name “${nextName}”` }, tokens, cssChanged: false }
      }
      if (tokens.some((t) => t.name === nextName)) {
        return {
          result: { name, result: 'error', message: `a token named ${nextName} already exists` },
          tokens,
          cssChanged: false,
        }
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
    let cssChanged = false
    if (canvasId === DEFAULT_CANVAS_ID && this.engine) {
      this.engine.stageToken(updated.name, updated.value)
      cssChanged = true
      if (updated.themes) {
        for (const [themeName, themeVal] of Object.entries(updated.themes)) {
          this.engine.stageToken(updated.name, themeVal, themeName)
        }
      }
      if (syncWrite) {
        this.engine.writeFileSafe(this.engine.tokensCssPath, this.engine.getTokensCss())
      }
    }
    return { result: { name: nextName, result: 'updated' }, tokens: canvas.tokens, cssChanged }
  }

  setToken(
    canvasId: string,
    nameInput: string,
    edit: Omit<TokenEdit, 'name'>,
  ): { result: TokenResult; tokens: DesignToken[] } | undefined {
    const out = this.applySetToken(canvasId, nameInput, edit, true)
    if (!out) return undefined
    return { result: out.result, tokens: out.tokens }
  }

  async setTokenAsync(
    canvasId: string,
    nameInput: string,
    edit: Omit<TokenEdit, 'name'>,
    intent?: string,
  ): Promise<{ result: TokenResult; tokens: DesignToken[] } | undefined> {
    const beforeCss =
      canvasId === DEFAULT_CANVAS_ID && this.engine
        ? existsSync(this.engine.tokensCssPath)
          ? readFileSync(this.engine.tokensCssPath, 'utf8')
          : null
        : null
    const out = this.applySetToken(canvasId, nameInput, edit, false)
    if (!out) return undefined
    if (canvasId === DEFAULT_CANVAS_ID && this.engine && out.cssChanged && out.result.result === 'updated') {
      if (intent && intent.trim()) {
        const snapshotMap = new Map<string, string | null>([[this.engine.tokensCssPath, beforeCss]])
        this.aiUndo.push(intent, snapshotMap)
        this.broadcastAiUndo()
      }
      await this.engine.writeFileImmediate(this.engine.tokensCssPath, this.engine.getTokensCss())
    }
    return { result: out.result, tokens: out.tokens }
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
