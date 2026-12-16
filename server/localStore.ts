import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import path from 'node:path'
import { nanoid } from 'nanoid'
import { stringify as yamlStringify } from 'yaml'
import {
  AiUndoRingBuffer,
  DEFAULT_UI_DEBOUNCE_MS,
  DEFAULT_UNDO_COALESCE_WINDOW_MS,
  DebouncedHashGuardedWriter,
  DesignEngine,
  STARTER_ARTIFACT_HTML,
  applyBatchDomPatch,
  applyDomPatch,
  artifactBaseName,
  checkTokens,
  extractDomTree,
  findSiblingHtmlFiles,
  flushFileToDisk,
  initializeStarterWorkspace,
  inspectWorkspaceReadiness,
  renderPreviewDocument,
  renderStandaloneDocument,
  stampElementRoscoId,
  type AiUndoSnapshot,
  type DebouncedWriteRequest,
  type DebouncedWriteResult,
  type TokenLintResult,
} from '../packages/design-engine/src/index.ts'
import type { PluginDomNode } from '../packages/plugin-contract/plugin-contract.d.ts'
import {
  LayoutStore,
  computeArrangedPositions,
  computeAutoPlacement,
  type ArrangeArtifactsInput,
} from './layoutStore.ts'
import type {
  BatchPatchOperation,
  BatchPatchResult,
  DesignArtifact,
  DomPatchOp,
  DomPatchResult,
} from '../packages/local-contracts/src/index.ts'
import {
  wireComponent,
  withWireComponents,
  type ComponentDef,
  type ComponentProp,
  type WireComponentDef,
} from '../shared/components.ts'
import {
  buildComponentInfos,
  changeComponentInstancesInHtml,
  expandRoscoUseTagsInHtml,
  extractComponentFromFrameHtml,
  insertComponentInstanceInHtml,
  parseComponentFile,
  renderComponentPreviewHtml,
  serializeComponentFile,
  slugifyComponentName,
  type ComponentInfoOut,
  type InstanceChangePayload,
} from './componentStore.ts'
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
  type DesignDecision,
  type ElementComment,
  type Frame,
  type GuidelineDoc,
  type MemoryProposal,
  type MemoryReference,
  type MissingTokenReference,
  type ServerMessage,
  type TokenDiffReport,
  type TokenGardenReport,
  type TokenUsageEntry,
  type WorkspaceInfo,
} from '../shared/types.ts'
import { readWorkspaceRegistry, recordRecentWorkspace } from './workspaceRegistry.ts'
import {
  buildManagedFontsCssBlock,
  deleteWorkspaceFont,
  fontMimeFromFilename,
  fontsAssetsDir,
  readWorkspaceFonts,
  setWorkspaceGoogleFonts,
  uploadWorkspaceFont,
  type WorkspaceFontsState,
} from './fontStore.ts'
import {
  addMemoryDecision,
  addMemoryProposal,
  getGuidelineHistory as readGuidelineHistory,
  pinMemoryReference,
  readMemoryState,
  resolveMemoryProposal,
  unpinMemoryReference,
  upsertOrDeleteGuideline,
  type GuidelineHistoryEntry,
  type WorkspaceMemoryState,
} from './memoryStore.ts'
import {
  createWorkspaceComment,
  moveWorkspaceCommentAnchor,
  readWorkspaceComments,
  replyWorkspaceComment,
  resolveWorkspaceComment,
} from './commentStore.ts'
import { dispatchWebhookEvent } from './webhookStore.ts'
import type { CustomFont } from '../shared/fonts.ts'
import type { CommentAnchorInput } from '../shared/comments.ts'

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
  private broadcastListeners = new Set<(canvasId: string, msg: ServerMessage, exceptClientId?: string) => void>()
  private workspaceChangeListeners = new Set<(workspaceRoot: string) => void>()
  private selection: LiveSelectionState = { frameId: null, frameIds: [], nodes: [], updatedAt: 0 }
  private aiUndo = new AiUndoRingBuffer(20)
  private debouncedWriter: DebouncedHashGuardedWriter | null = null
  private pendingDebouncedRequests = new Map<string, DebouncedWriteRequest>()
  private layoutStore: LayoutStore | null = null

  onBroadcast(listener: (canvasId: string, msg: ServerMessage, exceptClientId?: string) => void): () => void {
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

  private emitBroadcast(canvasId: string, msg: ServerMessage, exceptClientId?: string): void {
    for (const listener of this.broadcastListeners) {
      listener(canvasId, msg, exceptClientId)
    }
  }

  private broadcastAiUndo(): void {
    this.emitBroadcast(DEFAULT_CANVAS_ID, {
      type: 'ai:undo-state',
      aiUndo: this.getAiUndoState(),
    })
  }

  async withUndoCoalesce<T>(coalesceKey: string | undefined, fn: () => Promise<T>): Promise<T> {
    const clean = coalesceKey?.trim()
    if (!clean) return fn()
    this.aiUndo.setActiveCoalesce(clean, 120_000)
    try {
      return await fn()
    } finally {
      this.aiUndo.setActiveCoalesce(null)
    }
  }

  init(workspaceRoot: string): void {
    this.close()
    const resolvedRoot = path.resolve(workspaceRoot)
    this.workspaceRoot = resolvedRoot

    const engine = new DesignEngine(resolvedRoot)
    this.engine = engine
    const layoutStore = new LayoutStore(resolvedRoot)
    this.layoutStore = layoutStore

    const now = Date.now()
    const artifacts = engine.listArtifacts()
    const placed = layoutStore.reconcileArtifacts(
      artifacts.map((a) => ({ id: a.id, width: DEFAULT_FRAME_WIDTH, height: DEFAULT_FRAME_HEIGHT })),
      true,
    )
    const frames: Frame[] = []

    for (let i = 0; i < artifacts.length; i++) {
      const artifact = artifacts[i]!
      const pos = placed[i] ?? { x: 0, y: 0, width: DEFAULT_FRAME_WIDTH, height: DEFAULT_FRAME_HEIGHT }
      const entry = engine.getArtifactEntry(artifact.id)
      const frame: Frame = {
        id: artifact.id,
        canvasId: DEFAULT_CANVAS_ID,
        pageId: DEFAULT_PAGE_ID,
        name: artifact.id,
        x: pos.x,
        y: pos.y,
        width: pos.width,
        height: pos.height,
        html: entry?.html ?? '',
        createdAt: now,
        updatedAt: now,
        updatedBy: DEFAULT_ACTOR_NAME,
      }
      frames.push(frame)
    }

    const memory = readMemoryState(resolvedRoot)

    const defaultCanvas: Canvas = {
      id: DEFAULT_CANVAS_ID,
      name: 'Semantic Canvas',
      workspaceId: DEFAULT_WORKSPACE_ID,
      role: 'edit',
      pages: [{ id: DEFAULT_PAGE_ID, name: 'Page 1' }],
      frames,
      guides: [],
      guidelines: memory.guidelines,
      references: memory.references,
      components: [],
      tokens: engine.getTokens(),
      tokenThemes: engine.getTokenThemes(),
      createdAt: now,
      updatedAt: now,
    }

    this.canvases.set(defaultCanvas.id, defaultCanvas)
    for (const frame of frames) {
      this.frameIndex.set(frame.id, defaultCanvas.id)
    }
    this.syncComponentsFromEngine()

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
            const pos = this.layoutStore
              ? this.layoutStore.ensureArtifactPlaced(event.artifact.id, canvas.frames, true)
              : computeAutoPlacement(canvas.frames)
            const created: Frame = {
              id: event.artifact.id,
              canvasId: DEFAULT_CANVAS_ID,
              pageId: DEFAULT_PAGE_ID,
              name: event.artifact.id,
              x: pos.x,
              y: pos.y,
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
          this.layoutStore?.removeArtifact(event.artifactId, true)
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
        case 'components:updated': {
          const updatedDef = this.syncSingleComponentFromEngine(event.tag)
          this.emitBroadcast(DEFAULT_CANVAS_ID, {
            type: 'component',
            id: event.tag,
            component: updatedDef ? wireComponent(updatedDef) : null,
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
    this.pendingDebouncedRequests.clear()
    if (this.debouncedWriter) {
      this.debouncedWriter.close()
      this.debouncedWriter = null
    }
    if (this.layoutStore) {
      this.layoutStore.close()
      this.layoutStore = null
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
        usage: {},
      }
    }
    return {
      ...this.engine.getTokenDiff(),
      usage: this.engine.getTokenUsageMap(),
    }
  }

  getTokenUsageMap(): Record<string, TokenUsageEntry> {
    return this.engine ? this.engine.getTokenUsageMap() : {}
  }

  getDomTrees(): Record<string, PluginDomNode[]> {
    const out: Record<string, PluginDomNode[]> = {}
    const canvas = this.canvases.get(DEFAULT_CANVAS_ID)
    if (canvas) {
      for (const frame of canvas.frames) {
        out[frame.id] = extractDomTree(frame.html)
      }
    } else if (this.engine) {
      for (const art of this.engine.listArtifacts()) {
        const entry = this.engine.getArtifactEntry(art.id)
        if (entry) out[art.id] = extractDomTree(entry.html)
      }
    }
    return out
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
      comments: this.getComments(DEFAULT_CANVAS_ID),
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
      comments: this.getComments(DEFAULT_CANVAS_ID),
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
      comments: this.getComments(DEFAULT_CANVAS_ID),
    })

    return { createdFiles, workspace, canvas, aiUndo }
  }

  listArtifacts(): DesignArtifact[] {
    if (!this.engine) return []
    const canvas = this.canvases.get(DEFAULT_CANVAS_ID)
    const frameById = new Map((canvas?.frames ?? []).map((f) => [f.id, f]))
    return this.engine.listArtifacts().map((art) => {
      const frame = frameById.get(art.id)
      const persisted = this.layoutStore?.getFramePosition(art.id)
      const x = frame?.x ?? persisted?.x ?? 0
      const y = frame?.y ?? persisted?.y ?? 0
      const width = frame?.width ?? DEFAULT_FRAME_WIDTH
      const height = frame?.height ?? DEFAULT_FRAME_HEIGHT
      return {
        ...art,
        x,
        y,
        width,
        height,
      }
    })
  }

  getLayoutPositions(): Record<string, { x: number; y: number }> {
    return this.layoutStore ? this.layoutStore.getPositions() : {}
  }

  async flushLayoutNow(): Promise<void> {
    if (this.layoutStore) {
      await this.layoutStore.flushNow()
    }
  }

  private scheduleDebouncedWrite(req: DebouncedWriteRequest): Promise<DebouncedWriteResult> {
    if (!this.debouncedWriter) {
      return Promise.resolve({
        ok: false,
        debounced: false,
        reason: 'Debounced writer is not initialized.',
      })
    }
    if (req.flush) {
      this.pendingDebouncedRequests.delete(req.key)
    } else {
      this.pendingDebouncedRequests.set(req.key, req)
    }
    return this.debouncedWriter.schedule(req)
  }

  /**
   * Drain any pending debounced frame/token/layout writes to disk before shutdown.
   */
  async flushPendingWrites(timeoutMs = 2000): Promise<void> {
    const deadline = Date.now() + Math.max(0, timeoutMs)
    if (this.layoutStore) {
      await this.layoutStore.flushNow()
    }
    const writer = this.debouncedWriter
    if (!writer) return

    const flushPromises: Promise<DebouncedWriteResult>[] = []
    for (const [key, req] of this.pendingDebouncedRequests) {
      this.pendingDebouncedRequests.delete(key)
      if (writer.hasPending(key)) {
        flushPromises.push(
          writer.schedule({
            key: req.key,
            absPath: req.absPath,
            content: req.content,
            target: req.target,
            id: req.id,
            flush: true,
          }),
        )
      }
    }

    const remainingMs = () => Math.max(0, deadline - Date.now())
    if (flushPromises.length > 0) {
      await Promise.race([
        Promise.allSettled(flushPromises),
        new Promise<void>((resolve) => setTimeout(resolve, remainingMs())),
      ])
    }

    while (writer.hasPending() && Date.now() < deadline) {
      await new Promise<void>((resolve) => setTimeout(resolve, Math.min(20, remainingMs())))
    }
  }

  async patchLayout(input: {
    positions?: Record<string, { x: number; y: number; width?: number; height?: number }>
    frameId?: string
    x?: number
    y?: number
    width?: number
    height?: number
  }): Promise<{
    positions: Record<string, { x: number; y: number }>
    frames: Array<{ id: string; x: number; y: number }>
  }> {
    const canvas = this.canvases.get(DEFAULT_CANVAS_ID)
    const updates: Record<string, { x: number; y: number; width?: number; height?: number }> = {}
    if (input.positions && typeof input.positions === 'object') {
      for (const [key, pos] of Object.entries(input.positions)) {
        if (
          pos &&
          typeof pos.x === 'number' &&
          Number.isFinite(pos.x) &&
          typeof pos.y === 'number' &&
          Number.isFinite(pos.y)
        ) {
          updates[key] = {
            x: pos.x,
            y: pos.y,
            ...(typeof pos.width === 'number' && Number.isFinite(pos.width) && pos.width > 0
              ? { width: pos.width }
              : {}),
            ...(typeof pos.height === 'number' && Number.isFinite(pos.height) && pos.height > 0
              ? { height: pos.height }
              : {}),
          }
        }
      }
    }
    if (typeof input.frameId === 'string' && input.frameId.trim()) {
      const cleanId = input.frameId.trim()
      const hasX = typeof input.x === 'number' && Number.isFinite(input.x)
      const hasY = typeof input.y === 'number' && Number.isFinite(input.y)
      const hasW = typeof input.width === 'number' && Number.isFinite(input.width) && input.width > 0
      const hasH = typeof input.height === 'number' && Number.isFinite(input.height) && input.height > 0
      if (hasX || hasY || hasW || hasH) {
        const frame = canvas?.frames.find((f) => f.id === cleanId)
        const persisted = this.layoutStore?.getFramePosition(cleanId)
        updates[cleanId] = {
          x: hasX ? input.x! : (frame?.x ?? persisted?.x ?? 0),
          y: hasY ? input.y! : (frame?.y ?? persisted?.y ?? 0),
          ...(hasW ? { width: input.width! } : {}),
          ...(hasH ? { height: input.height! } : {}),
        }
      }
    }

    const changedFrames: Array<{ id: string; x: number; y: number }> = []
    const resizedFrames: Frame[] = []
    const now = Date.now()

    if (this.layoutStore && Object.keys(updates).length > 0) {
      const layoutPath = path.resolve(this.layoutStore.getFilePath())
      const beforeLayout = existsSync(layoutPath) ? readFileSync(layoutPath, 'utf8') : null
      this.aiUndo.push('Move artboard', new Map([[layoutPath, beforeLayout]]), {
        coalesceKey: 'layout',
        coalesceWindowMs: DEFAULT_UNDO_COALESCE_WINDOW_MS,
      })
      this.broadcastAiUndo()
      this.layoutStore.setPositions(updates, false)
      await this.layoutStore.flushNow()
    }

    if (canvas) {
      for (const [key, pos] of Object.entries(updates)) {
        const cleanId = key.replace(/^(?:design-system\/)?artifacts\//, '').replace(/\.html$/i, '')
        const frame = canvas.frames.find((f) => f.id === cleanId || f.id === key)
        if (frame) {
          frame.x = pos.x
          frame.y = pos.y
          let sizeChanged = false
          if (typeof pos.width === 'number' && pos.width !== frame.width) {
            frame.width = pos.width
            sizeChanged = true
          }
          if (typeof pos.height === 'number' && pos.height !== frame.height) {
            frame.height = pos.height
            sizeChanged = true
          }
          frame.updatedAt = now
          changedFrames.push({ id: frame.id, x: frame.x, y: frame.y })
          if (sizeChanged) resizedFrames.push(frame)
        }
      }
      if (changedFrames.length > 0) {
        canvas.updatedAt = now
      }
    }

    const positions = this.getLayoutPositions()
    this.emitBroadcast(DEFAULT_CANVAS_ID, {
      type: 'layout:updated',
      positions,
      frames: changedFrames,
    })
    for (const frame of resizedFrames) {
      this.emitBroadcast(DEFAULT_CANVAS_ID, {
        type: 'frame:updated',
        frame,
        actor: ENGINE_ACTOR,
      })
    }

    return { positions, frames: changedFrames }
  }

  async arrangeArtifacts(input: ArrangeArtifactsInput & { intent?: string }): Promise<{
    mode: ArrangeArtifactsInput['mode']
    movedCount: number
    frames: Array<{ id: string; x: number; y: number }>
    positions: Record<string, { x: number; y: number }>
  }> {
    const canvas = this.canvases.get(DEFAULT_CANVAS_ID)
    if (!canvas) {
      return { mode: input.mode, movedCount: 0, frames: [], positions: this.getLayoutPositions() }
    }
    const boxes = canvas.frames.map((f) => ({
      id: f.id,
      x: f.x,
      y: f.y,
      width: f.width,
      height: f.height,
    }))
    const planned = computeArrangedPositions(boxes, input)
    if (planned.length === 0) {
      return { mode: input.mode, movedCount: 0, frames: [], positions: this.getLayoutPositions() }
    }

    if (this.layoutStore) {
      const layoutPath = path.resolve(this.layoutStore.getFilePath())
      const beforeLayout = existsSync(layoutPath) ? readFileSync(layoutPath, 'utf8') : null
      this.aiUndo.push(
        input.intent?.trim() || `Arrange ${planned.length} artboard(s) (${input.mode})`,
        new Map([[layoutPath, beforeLayout]]),
      )
      this.broadcastAiUndo()
    }

    const posRecord: Record<string, { x: number; y: number }> = {}
    for (const item of planned) {
      posRecord[item.id] = { x: item.x, y: item.y }
    }
    const patched = await this.patchLayout({ positions: posRecord })
    return {
      mode: input.mode,
      movedCount: planned.length,
      frames: planned,
      positions: patched.positions,
    }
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
        const pos = this.layoutStore
          ? this.layoutStore.ensureArtifactPlaced(entry.artifact.id, canvas.frames, true)
          : computeAutoPlacement(canvas.frames)
        const created: Frame = {
          id: entry.artifact.id,
          canvasId: DEFAULT_CANVAS_ID,
          pageId: DEFAULT_PAGE_ID,
          name: entry.artifact.id,
          x: pos.x,
          y: pos.y,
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

  async upsertArtifactHtmlAsync(
    id: string,
    html: string,
    intent?: string,
    size?: { width?: number; height?: number },
  ): Promise<DesignArtifact | null> {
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

    this.syncFrameInCanvas(updated.entry.artifact.id, updated.entry.html, size)
    if (intent && intent.trim()) {
      this.broadcastAiUndo()
    }
    await updated.flushPromise
    return updated.entry.artifact
  }

  private syncFrameInCanvas(frameId: string, html: string, size?: { width?: number; height?: number }): void {
    const canvas = this.canvases.get(DEFAULT_CANVAS_ID)
    if (!canvas) return
    const now = Date.now()
    const existing = canvas.frames.find((f) => f.id === frameId)
    if (existing) {
      existing.html = html
      if (size?.width && size.width > 0) existing.width = Math.round(size.width)
      if (size?.height && size.height > 0) existing.height = Math.round(size.height)
      if ((size?.width || size?.height) && this.layoutStore) {
        this.layoutStore.setPosition(frameId, {
          x: existing.x,
          y: existing.y,
          width: existing.width,
          height: existing.height,
        })
      }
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
      const savedPos = this.layoutStore?.getFramePosition(frameId)
      const pos = this.layoutStore
        ? this.layoutStore.ensureArtifactPlaced(frameId, canvas.frames, true)
        : computeAutoPlacement(canvas.frames)
      const width =
        size?.width && size.width > 0
          ? Math.round(size.width)
          : savedPos?.width && savedPos.width > 0
            ? Math.round(savedPos.width)
            : DEFAULT_FRAME_WIDTH
      const height =
        size?.height && size.height > 0
          ? Math.round(size.height)
          : savedPos?.height && savedPos.height > 0
            ? Math.round(savedPos.height)
            : DEFAULT_FRAME_HEIGHT
      if ((size?.width || size?.height) && this.layoutStore) {
        this.layoutStore.setPosition(frameId, { x: pos.x, y: pos.y, width, height })
      }
      const created: Frame = {
        id: frameId,
        canvasId: DEFAULT_CANVAS_ID,
        pageId: DEFAULT_PAGE_ID,
        name: frameId,
        x: pos.x,
        y: pos.y,
        width,
        height,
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
      dispatchWebhookEvent(this.workspaceRoot, 'frame.created', {
        frameId: created.id,
        name: created.name,
        canvasId: DEFAULT_CANVAS_ID,
        width: created.width,
        height: created.height,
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
    const fonts = readWorkspaceFonts(this.workspaceRoot)
    if (this.engine) {
      return this.engine.renderPreview(frameId, html, fonts)
    }
    return renderPreviewDocument({
      frameId,
      html,
      tokensCss: '',
      components: new Map(),
      ...(fonts.googleFonts.length ? { googleFonts: fonts.googleFonts } : {}),
      ...(fonts.customFonts.length ? { customFonts: fonts.customFonts } : {}),
      includeRuntime: true,
      includeLiveWs: true,
    })
  }

  private resolveLocalAssetDataUri(rawUrl: string): string | null {
    const trimmed = rawUrl.trim()
    if (!trimmed || /^(?:data:|https?:|mailto:|tel:|javascript:|#)/i.test(trimmed)) {
      return null
    }
    const cleanPath = trimmed.split(/[?#]/, 1)[0] ?? ''
    if (!cleanPath) return null

    // 1. In-memory uploaded asset route (/a/:id)
    const aMatch = /^\/a\/([^/]+)$/.exec(cleanPath)
    if (aMatch) {
      const asset = this.getAsset(aMatch[1]!)
      if (!asset) return null
      return `data:${asset.mime};base64,${Buffer.from(asset.bytes).toString('base64')}`
    }

    // 2. Workspace custom font (/assets/fonts/:name, /_preview/assets/fonts/:name, ./assets/fonts/:name, ../assets/fonts/:name)
    const fontMatch = /^(?:\.\.?\/|\/_preview\/|\/)?assets\/fonts\/([^/]+)$/.exec(cleanPath)
    if (fontMatch) {
      let decoded = fontMatch[1]!
      try {
        decoded = decodeURIComponent(decoded)
      } catch {
        /* keep raw */
      }
      const safeName = path.basename(decoded)
      if (!safeName || safeName !== decoded || safeName.includes('..')) return null
      const mime = fontMimeFromFilename(safeName)
      if (!mime) return null
      const fontsDir = fontsAssetsDir(this.workspaceRoot)
      const absPath = path.resolve(fontsDir, safeName)
      if (!absPath.startsWith(fontsDir + path.sep) || !existsSync(absPath)) return null
      try {
        if (!statSync(absPath).isFile()) return null
        const buf = readFileSync(absPath)
        return `data:${mime};base64,${buf.toString('base64')}`
      } catch {
        return null
      }
    }

    // 3. Workspace asset (/assets/:name, /_preview/assets/:name, ./assets/:name, ../assets/:name)
    const assetMatch = /^(?:\.\.?\/|\/_preview\/|\/)?assets\/([^/]+)$/.exec(cleanPath)
    if (assetMatch) {
      let decoded = assetMatch[1]!
      try {
        decoded = decodeURIComponent(decoded)
      } catch {
        /* keep raw */
      }
      const safeName = path.basename(decoded)
      if (!safeName || safeName !== decoded || safeName.includes('..')) return null
      const ext = path.extname(safeName).toLowerCase()
      const mime =
        ext === '.png'
          ? 'image/png'
          : ext === '.jpg' || ext === '.jpeg'
            ? 'image/jpeg'
            : ext === '.webp'
              ? 'image/webp'
              : ext === '.svg'
                ? 'image/svg+xml'
                : ext === '.gif'
                  ? 'image/gif'
                  : 'application/octet-stream'
      const assetsDir = path.resolve(this.workspaceRoot, 'assets')
      const absPath = path.resolve(assetsDir, safeName)
      if (!absPath.startsWith(assetsDir + path.sep) || !existsSync(absPath)) return null
      try {
        if (!statSync(absPath).isFile()) return null
        const buf = readFileSync(absPath)
        return `data:${mime};base64,${buf.toString('base64')}`
      } catch {
        return null
      }
    }

    return null
  }

  exportStandaloneHtml(frameId: string, overrideHtml?: string): string | null {
    const frame = this.getFrame(frameId)
    const entry = this.engine?.getArtifactEntry(frameId)
    const html = overrideHtml ?? frame?.html ?? entry?.html
    if (html === undefined) return null
    const fonts = readWorkspaceFonts(this.workspaceRoot)
    const resolveAssetDataUri = (rawUrl: string) => this.resolveLocalAssetDataUri(rawUrl)
    if (this.engine) {
      return this.engine.exportStandaloneHtml(frameId, {
        overrideHtml: html,
        fonts,
        resolveAssetDataUri,
      })
    }
    return renderStandaloneDocument({
      html,
      tokensCss: '',
      components: new Map(),
      ...(fonts.googleFonts.length ? { googleFonts: fonts.googleFonts } : {}),
      ...(fonts.customFonts.length ? { customFonts: fonts.customFonts } : {}),
      resolveAssetDataUri,
    })
  }

  /* ---- Fonts ---- */

  getFontsState(): WorkspaceFontsState {
    return readWorkspaceFonts(this.workspaceRoot)
  }

  private async syncFontsCssHeader(state: WorkspaceFontsState): Promise<void> {
    if (!this.engine) return
    const block = buildManagedFontsCssBlock(state)
    const res = await this.engine.syncFontHeaderImmediate(block)
    const canvas = this.canvases.get(DEFAULT_CANVAS_ID)
    if (canvas) {
      canvas.tokens = this.engine.getTokens()
      canvas.tokenThemes = this.engine.getTokenThemes()
      canvas.updatedAt = Date.now()
      this.emitBroadcast(DEFAULT_CANVAS_ID, {
        type: 'tokens',
        tokens: canvas.tokens,
        themes: canvas.tokenThemes,
        actor: ENGINE_ACTOR,
      })
    } else if (res.changed) {
      this.emitBroadcast(DEFAULT_CANVAS_ID, {
        type: 'tokens',
        tokens: this.engine.getTokens(),
        themes: this.engine.getTokenThemes(),
        actor: ENGINE_ACTOR,
      })
    }
  }

  async uploadFontAsync(input: {
    filename: string
    bytes: Uint8Array
    family?: string
    weight?: string
    style?: string
  }): Promise<CustomFont> {
    const out = await uploadWorkspaceFont(this.workspaceRoot, input)
    await this.syncFontsCssHeader(out.state)
    return out.font
  }

  async deleteFontAsync(fontId: string): Promise<boolean> {
    const out = await deleteWorkspaceFont(this.workspaceRoot, fontId)
    if (out.deleted) {
      await this.syncFontsCssHeader(out.state)
    }
    return out.deleted
  }

  async setGoogleFontsAsync(families: readonly string[]): Promise<WorkspaceFontsState> {
    const state = await setWorkspaceGoogleFonts(this.workspaceRoot, families)
    await this.syncFontsCssHeader(state)
    return state
  }

  /* ---- Memory ---- */

  getMemoryState(): WorkspaceMemoryState {
    return readMemoryState(this.workspaceRoot)
  }

  getGuidelineHistory(name: string): GuidelineHistoryEntry[] {
    return readGuidelineHistory(this.workspaceRoot, name)
  }

  async setGuidelineAsync(
    canvasId: string,
    rawName: string,
    markdown: string,
    title?: string,
    updatedBy = DEFAULT_ACTOR_NAME,
  ): Promise<{ name: string; doc: GuidelineDoc | null } | undefined> {
    const canvas = this.canvases.get(canvasId)
    if (!canvas) return undefined
    const out = await upsertOrDeleteGuideline(this.workspaceRoot, rawName, { markdown, title, updatedBy })
    canvas.guidelines = out.state.guidelines
    canvas.updatedAt = Date.now()
    this.emitBroadcast(canvasId, {
      type: 'guidelines',
      name: out.name,
      doc: out.doc,
      actor: ENGINE_ACTOR,
    })
    return { name: out.name, doc: out.doc }
  }

  async pinReferenceAsync(
    canvasId: string,
    frameId: string,
    pinnedBy = DEFAULT_ACTOR_NAME,
  ): Promise<MemoryReference | undefined> {
    const canvas = this.canvases.get(canvasId)
    if (!canvas) return undefined
    const frame = canvas.frames.find((f) => f.id === frameId)
    if (!frame) return undefined
    const out = await pinMemoryReference(this.workspaceRoot, {
      frameId: frame.id,
      title: frame.name,
      html: frame.html,
      width: frame.width,
      height: frame.height,
      pinnedBy,
    })
    canvas.references = out.state.references
    canvas.updatedAt = Date.now()
    this.emitBroadcast(canvasId, {
      type: 'reference',
      id: out.reference.id,
      reference: out.reference,
      actor: ENGINE_ACTOR,
    })
    return out.reference
  }

  async unpinReferenceAsync(canvasId: string, refId: string): Promise<boolean> {
    const canvas = this.canvases.get(canvasId)
    if (!canvas) return false
    const out = await unpinMemoryReference(this.workspaceRoot, refId)
    canvas.references = out.state.references
    canvas.updatedAt = Date.now()
    if (out.removed) {
      this.emitBroadcast(canvasId, {
        type: 'reference',
        id: refId,
        reference: null,
        actor: ENGINE_ACTOR,
      })
    }
    return out.removed
  }

  async addDecisionAsync(
    canvasId: string,
    input: {
      text: string
      summary?: string
      source?: 'feedback' | 'comment' | 'chat'
      frameId?: string
      from?: string
      agentName?: string
    },
  ): Promise<DesignDecision | undefined> {
    const canvas = this.canvases.get(canvasId)
    if (!canvas) return undefined
    const out = await addMemoryDecision(this.workspaceRoot, input)
    this.emitBroadcast(canvasId, { type: 'decision', decision: out.decision })
    return out.decision
  }

  async addProposalAsync(
    canvasId: string,
    input: {
      guideName: string
      guideTitle?: string
      rule: string
      rationale: string
      basedOn?: string[]
    },
  ): Promise<MemoryProposal | undefined> {
    const canvas = this.canvases.get(canvasId)
    if (!canvas) return undefined
    const out = await addMemoryProposal(this.workspaceRoot, input)
    this.emitBroadcast(canvasId, { type: 'proposal', proposal: out.proposal })
    return out.proposal
  }

  async resolveProposalAsync(
    canvasId: string,
    proposalId: string,
    accept: boolean,
    resolvedBy = DEFAULT_ACTOR_NAME,
  ): Promise<MemoryProposal | null> {
    const canvas = this.canvases.get(canvasId)
    if (!canvas) return null
    const out = await resolveMemoryProposal(this.workspaceRoot, proposalId, accept, resolvedBy)
    if (!out) return null
    canvas.guidelines = out.state.guidelines
    canvas.updatedAt = Date.now()
    if (out.updatedGuideline) {
      this.emitBroadcast(canvasId, {
        type: 'guidelines',
        name: out.updatedGuideline.name,
        doc: out.updatedGuideline.doc,
        actor: ENGINE_ACTOR,
      })
    }
    this.emitBroadcast(canvasId, { type: 'proposal', proposal: out.proposal })
    return out.proposal
  }

  /* ---- Comments ---- */

  getComments(canvasId = DEFAULT_CANVAS_ID): ElementComment[] {
    return readWorkspaceComments(this.workspaceRoot).filter((c) => c.canvasId === canvasId)
  }

  async addCommentAsync(input: {
    canvasId: string
    frameId?: string
    pageId?: string
    elementId?: string
    snippet?: string
    x?: number
    y?: number
    elementOrigin?: { x: number; y: number }
    from?: string
    text: string
  }): Promise<ElementComment> {
    const comment = await createWorkspaceComment(this.workspaceRoot, input)
    this.emitBroadcast(input.canvasId, { type: 'comment', comment })
    dispatchWebhookEvent(this.workspaceRoot, 'comment.created', {
      commentId: comment.id,
      canvasId: comment.canvasId,
      frameId: comment.frameId ?? null,
      from: comment.from,
      text: comment.text,
    })
    return comment
  }

  async replyCommentAsync(commentId: string, input: { text: string; from?: string }): Promise<ElementComment | null> {
    const reply = await replyWorkspaceComment(this.workspaceRoot, commentId, input)
    if (!reply) return null
    this.emitBroadcast(reply.canvasId, { type: 'comment', comment: reply })
    dispatchWebhookEvent(this.workspaceRoot, 'comment.replied', {
      commentId: reply.id,
      parentId: reply.parentId ?? null,
      canvasId: reply.canvasId,
      frameId: reply.frameId ?? null,
      from: reply.from,
      text: reply.text,
    })
    return reply
  }

  async resolveCommentAsync(
    commentId: string,
    resolvedBy = DEFAULT_ACTOR_NAME,
    explicitResolved?: boolean,
  ): Promise<ElementComment | null> {
    const updated = await resolveWorkspaceComment(this.workspaceRoot, commentId, resolvedBy, explicitResolved)
    if (!updated) return null
    this.emitBroadcast(updated.canvasId, { type: 'comment', comment: updated })
    dispatchWebhookEvent(this.workspaceRoot, 'comment.resolved', {
      commentId: updated.id,
      canvasId: updated.canvasId,
      frameId: updated.frameId ?? null,
      resolved: Boolean(updated.resolvedAt),
      resolvedBy: updated.resolvedBy ?? null,
    })
    return updated
  }

  stampElementId(frameId: string, selector: string): { elementId: string } | null {
    const frame = this.getFrame(frameId)
    if (!frame || !frame.html) return null
    const stamped = stampElementRoscoId(frame.html, selector)
    if (!stamped) return null
    if (stamped.changed) {
      frame.html = stamped.html
      frame.updatedAt = Date.now()
      frame.updatedBy = DEFAULT_ACTOR_NAME
      if (frame.canvasId === DEFAULT_CANVAS_ID && this.engine?.getArtifact(frameId)) {
        this.engine.writeArtifactHtml(frameId, stamped.html)
      }
      this.emitBroadcast(frame.canvasId, {
        type: 'frame:updated',
        frame,
        actor: ENGINE_ACTOR,
      })
    }
    return { elementId: stamped.elementId }
  }

  async moveCommentAnchorAsync(commentId: string, anchor: CommentAnchorInput): Promise<ElementComment | null> {
    const moved = await moveWorkspaceCommentAnchor(this.workspaceRoot, commentId, anchor)
    if (!moved) return null
    for (const comment of moved.updated) {
      this.emitBroadcast(comment.canvasId, { type: 'comment', comment })
    }
    return moved.root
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
    options?: { position?: { x: number; y: number }; explicitArtifactId?: boolean },
  ): Promise<BatchPatchResult> {
    const t0 = performance.now()
    if (!this.engine) {
      return {
        ok: false,
        disposition: 'REFUSED',
        appliedCount: 0,
        failedIndex: 0,
        reason: 'Design engine is not initialized.',
        updatedFiles: [],
      }
    }
    const cleanIntent = intent.trim()
    if (!cleanIntent) {
      return {
        ok: false,
        disposition: 'REFUSED',
        appliedCount: 0,
        failedIndex: 0,
        reason: 'batch_patch requires a non-empty intent.',
        updatedFiles: [],
      }
    }

    const cloneOps = operations.filter((op) => op.op === 'clone_artboard')
    if (cloneOps.length === 0 && !options?.position) {
      const entry = this.engine.getArtifactEntry(frameId)
      if (!entry) {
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
      return { ...result, durationMs: Number((performance.now() - t0).toFixed(3)) }
    }

    // Extended batch_patch with clone_artboard and/or artboard position updates.
    const canvas = this.canvases.get(DEFAULT_CANVAS_ID)
    const beforeMap = new Map<string, string | null>()
    const layoutPath = this.layoutStore?.getFilePath() ?? path.join(this.workspaceRoot, '.canvas', 'layout.json')
    const resolvedLayoutPath = path.resolve(layoutPath)
    beforeMap.set(resolvedLayoutPath, existsSync(resolvedLayoutPath) ? readFileSync(resolvedLayoutPath, 'utf8') : null)

    const stagedWrites = new Map<string, string>()
    const clonedArtifacts: NonNullable<BatchPatchResult['clonedArtifacts']> = []
    const placedBoxes: Array<{ id: string; x: number; width: number }> = (canvas?.frames ?? []).map((f) => ({
      id: f.id,
      x: f.x,
      width: f.width,
    }))
    const stagedArtifacts = new Map<string, { artifact: DesignArtifact; html: string }>()
    const domOps: Array<{ op: BatchPatchOperation; originalIndex: number }> = []
    let lastClonedId: string | null = null

    for (let i = 0; i < operations.length; i++) {
      const op = operations[i]!
      if (op.op !== 'clone_artboard') {
        domOps.push({ op, originalIndex: i })
        continue
      }

      const sourceId = typeof op.source === 'string' ? op.source.trim() : ''
      const targetId = typeof op.target === 'string' ? op.target.trim() : ''
      const sourceInfo = sourceId ? artifactBaseName(`${sourceId}.html`) : null
      const targetInfo = targetId ? artifactBaseName(`${targetId}.html`) : null
      if (!sourceInfo || sourceInfo.id !== sourceId || !targetInfo || targetInfo.id !== targetId) {
        return {
          ok: false,
          disposition: 'REFUSED',
          appliedCount: 0,
          failedIndex: i,
          reason: `clone_artboard at index ${i} requires valid "source" and "target" artifact ids.`,
          updatedFiles: [],
        }
      }

      const sourceStaged = stagedArtifacts.get(sourceId)
      const sourceEngine = this.engine.getArtifactEntry(sourceId)
      const sourceHtml = sourceStaged?.html ?? sourceEngine?.html
      if (sourceHtml === undefined) {
        return {
          ok: false,
          disposition: 'REFUSED',
          appliedCount: 0,
          failedIndex: i,
          reason: `Source artifact "${sourceId}" not found for clone_artboard.`,
          updatedFiles: [],
        }
      }

      const targetHtmlPath = path.resolve(path.join(this.engine.artifactsDir, `${targetId}.html`))
      if (!beforeMap.has(targetHtmlPath)) {
        beforeMap.set(targetHtmlPath, existsSync(targetHtmlPath) ? readFileSync(targetHtmlPath, 'utf8') : null)
      }
      stagedWrites.set(targetHtmlPath, sourceHtml)

      const sourceDataPath = path.join(this.engine.artifactsDir, `${sourceInfo.baseName}.data.yaml`)
      let targetDataPath: string | undefined
      if (sourceInfo.baseName !== targetInfo.baseName && existsSync(sourceDataPath)) {
        targetDataPath = path.resolve(path.join(this.engine.artifactsDir, `${targetInfo.baseName}.data.yaml`))
        if (!beforeMap.has(targetDataPath)) {
          beforeMap.set(targetDataPath, existsSync(targetDataPath) ? readFileSync(targetDataPath, 'utf8') : null)
        }
        stagedWrites.set(targetDataPath, readFileSync(sourceDataPath, 'utf8'))
      }

      const explicitPos = op.position ?? (cloneOps.length === 1 ? options?.position : undefined)
      const pos =
        explicitPos && Number.isFinite(explicitPos.x) && Number.isFinite(explicitPos.y)
          ? { x: explicitPos.x, y: explicitPos.y }
          : computeAutoPlacement(placedBoxes)

      const sourceFrame = canvas?.frames.find((f) => f.id === sourceId)
      const width = sourceFrame?.width ?? DEFAULT_FRAME_WIDTH
      const height = sourceFrame?.height ?? DEFAULT_FRAME_HEIGHT
      placedBoxes.push({ id: targetId, x: pos.x, width })

      const targetArtifact: DesignArtifact = {
        id: targetInfo.id,
        name: targetInfo.baseName,
        projection: targetInfo.projection,
        htmlPath: targetHtmlPath,
        ...(targetDataPath ? { dataPath: targetDataPath } : {}),
        sha256: '',
      }
      stagedArtifacts.set(targetId, { artifact: targetArtifact, html: sourceHtml })
      clonedArtifacts.push({ source: sourceId, target: targetId, x: pos.x, y: pos.y, width, height })
      lastClonedId = targetId
    }

    const domTargetId =
      lastClonedId && (!options?.explicitArtifactId || frameId === cloneOps[0]?.source) ? lastClonedId : frameId

    let domVerification: BatchPatchResult['verification']
    if (domOps.length > 0) {
      const stagedTarget = stagedArtifacts.get(domTargetId)
      const existingTarget = this.engine.getArtifactEntry(domTargetId)
      const targetArtifact = stagedTarget?.artifact ?? existingTarget?.artifact
      const targetHtml = stagedTarget?.html ?? existingTarget?.html
      if (!targetArtifact || targetHtml === undefined) {
        return {
          ok: false,
          disposition: 'REFUSED',
          appliedCount: 0,
          failedIndex: domOps[0]!.originalIndex,
          reason: `Artifact "${domTargetId}" not found.`,
          updatedFiles: [],
        }
      }

      const candidatePaths = [
        targetArtifact.htmlPath,
        ...findSiblingHtmlFiles(this.engine.artifactsDir, targetArtifact.name),
        path.join(this.engine.artifactsDir, `${targetArtifact.name}.data.yaml`),
      ]
      for (const cp of candidatePaths) {
        const resolved = path.resolve(cp)
        if (!beforeMap.has(resolved)) {
          beforeMap.set(resolved, existsSync(resolved) ? readFileSync(resolved, 'utf8') : null)
        }
      }

      const domResult = applyBatchDomPatch({
        artifact: targetArtifact,
        html: targetHtml,
        operations: domOps.map((d) => d.op),
        artifactsDir: this.engine.artifactsDir,
        writeFile: (absPath, content) => {
          stagedWrites.set(path.resolve(absPath), content)
        },
      })
      if (!domResult.ok) {
        const mappedFailedIndex =
          domResult.failedIndex !== undefined
            ? (domOps[domResult.failedIndex]?.originalIndex ?? domResult.failedIndex)
            : undefined
        return {
          ...domResult,
          ...(mappedFailedIndex !== undefined ? { failedIndex: mappedFailedIndex } : {}),
        }
      }
      domVerification = domResult.verification
    }

    // Apply all staged file writes in memory and disk.
    const flushes: Promise<void>[] = []
    const updatedFiles: string[] = []
    for (const [absPath, content] of stagedWrites) {
      this.engine.recordSelfWrite(absPath, content)
      this.engine.reloadFromDiskFile(absPath, content)
      updatedFiles.push(absPath)
      flushes.push(flushFileToDisk(absPath, content))
    }

    // Update layoutStore & canvas frames.
    const layoutUpdates: Record<string, { x: number; y: number }> = {}
    for (const cloned of clonedArtifacts) {
      layoutUpdates[cloned.target] = { x: cloned.x, y: cloned.y }
    }
    if (
      cloneOps.length === 0 &&
      options?.position &&
      Number.isFinite(options.position.x) &&
      Number.isFinite(options.position.y)
    ) {
      layoutUpdates[frameId] = { x: options.position.x, y: options.position.y }
    }

    const layoutChanged = Object.keys(layoutUpdates).length > 0
    if (layoutChanged && this.layoutStore) {
      this.layoutStore.setPositions(layoutUpdates, false)
      updatedFiles.push(resolvedLayoutPath)
      flushes.push(this.layoutStore.flushNow())
    }

    const touchedMap = new Map<string, string | null>()
    for (const resolved of updatedFiles) {
      touchedMap.set(resolved, beforeMap.has(resolved) ? beforeMap.get(resolved)! : null)
    }
    if (touchedMap.size > 0) {
      this.aiUndo.push(cleanIntent, touchedMap)
      this.broadcastAiUndo()
    }

    const now = Date.now()
    if (canvas) {
      for (const cloned of clonedArtifacts) {
        const entry = this.engine.getArtifactEntry(cloned.target)
        const html =
          entry?.html ??
          stagedWrites.get(path.resolve(path.join(this.engine.artifactsDir, `${cloned.target}.html`))) ??
          ''
        const existing = canvas.frames.find((f) => f.id === cloned.target)
        if (existing) {
          existing.x = cloned.x
          existing.y = cloned.y
          existing.html = html
          existing.updatedAt = now
          existing.updatedBy = DEFAULT_ACTOR_NAME
          this.emitBroadcast(DEFAULT_CANVAS_ID, { type: 'frame:updated', frame: existing, actor: ENGINE_ACTOR })
        } else {
          const z = frontOf(canvas.frames)
          const created: Frame = {
            id: cloned.target,
            canvasId: DEFAULT_CANVAS_ID,
            pageId: DEFAULT_PAGE_ID,
            name: cloned.target,
            x: cloned.x,
            y: cloned.y,
            width: cloned.width,
            height: cloned.height,
            html,
            createdAt: now,
            updatedAt: now,
            updatedBy: DEFAULT_ACTOR_NAME,
            ...(z !== undefined ? { z } : {}),
          }
          canvas.frames.push(created)
          canvas.frames.sort(byStack)
          this.frameIndex.set(created.id, DEFAULT_CANVAS_ID)
          this.emitBroadcast(DEFAULT_CANVAS_ID, { type: 'frame:created', frame: created, actor: ENGINE_ACTOR })
        }
      }

      if (cloneOps.length === 0 && options?.position) {
        const targetFrame = canvas.frames.find((f) => f.id === frameId)
        if (targetFrame) {
          targetFrame.x = options.position.x
          targetFrame.y = options.position.y
          targetFrame.updatedAt = now
        }
      }

      const clonedIdSet = new Set(clonedArtifacts.map((c) => c.target))
      for (const updatedPath of updatedFiles) {
        if (updatedPath === resolvedLayoutPath) continue
        for (const candidate of canvas.frames) {
          if (clonedIdSet.has(candidate.id)) continue
          const candEntry = this.engine.getArtifactEntry(candidate.id)
          if (candEntry && path.resolve(candEntry.artifact.htmlPath) === path.resolve(updatedPath)) {
            candidate.html = candEntry.html
            candidate.updatedAt = now
            candidate.updatedBy = DEFAULT_ACTOR_NAME
            this.emitBroadcast(DEFAULT_CANVAS_ID, { type: 'frame:updated', frame: candidate, actor: ENGINE_ACTOR })
          }
        }
      }

      if (layoutChanged) {
        const changedLayoutFrames: Array<{ id: string; x: number; y: number }> = []
        for (const key of Object.keys(layoutUpdates)) {
          const f = canvas.frames.find((cand) => cand.id === key)
          if (f) changedLayoutFrames.push({ id: f.id, x: f.x, y: f.y })
        }
        this.emitBroadcast(DEFAULT_CANVAS_ID, {
          type: 'layout:updated',
          positions: this.getLayoutPositions(),
          frames: changedLayoutFrames,
        })
      }
      canvas.updatedAt = now
    }

    await Promise.all(flushes)
    return {
      ok: true,
      disposition: 'CARRIED',
      appliedCount: operations.length,
      updatedFiles,
      ...(clonedArtifacts.length > 0 ? { clonedArtifacts } : {}),
      ...(domVerification && domVerification.length > 0 ? { verification: domVerification } : {}),
      durationMs: Number((performance.now() - t0).toFixed(3)),
    }
  }

  async uiEditFrame(
    frameId: string,
    input: UpdateFramePatch & { baseHash?: string | null; flush?: boolean; clientId?: string },
  ): Promise<{ ok: boolean; frame?: Frame; write?: DebouncedWriteResult; error?: string }> {
    const canvasId = this.frameIndex.get(frameId)
    if (!canvasId) return { ok: false, error: 'frame not found' }
    const canvas = this.canvases.get(canvasId)
    if (!canvas) return { ok: false, error: 'canvas not found' }
    const frame = canvas.frames.find((candidate) => candidate.id === frameId)
    if (!frame) return { ok: false, error: 'frame not found' }

    const prevHtml = frame.html
    const now = Date.now()
    if (input.name !== undefined) frame.name = input.name
    if (typeof input.x === 'number' && Number.isFinite(input.x)) frame.x = input.x
    if (typeof input.y === 'number' && Number.isFinite(input.y)) frame.y = input.y
    if (typeof input.width === 'number' && Number.isFinite(input.width)) frame.width = input.width
    if (typeof input.height === 'number' && Number.isFinite(input.height)) frame.height = input.height
    if (input.html !== undefined) {
      if (canvasId === DEFAULT_CANVAS_ID && this.engine && input.html !== prevHtml) {
        const entry = this.engine.getArtifactEntry(frameId)
        if (entry) {
          const beforeContent = existsSync(entry.artifact.htmlPath)
            ? readFileSync(entry.artifact.htmlPath, 'utf8')
            : prevHtml
          this.aiUndo.push(`Edit ${frame.name}`, new Map([[entry.artifact.htmlPath, beforeContent]]), {
            coalesceKey: `ui-edit:frame:${frameId}`,
            coalesceWindowMs: DEFAULT_UNDO_COALESCE_WINDOW_MS,
          })
          this.broadcastAiUndo()
        }
      }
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

    const clientId = typeof input.clientId === 'string' && input.clientId.trim() ? input.clientId.trim() : undefined
    this.emitBroadcast(
      canvasId,
      {
        type: 'frame:updated',
        frame,
        actor: clientId ? { ...ENGINE_ACTOR, clientId } : ENGINE_ACTOR,
      },
      clientId,
    )

    if (input.html !== undefined && canvasId === DEFAULT_CANVAS_ID && this.engine && this.debouncedWriter) {
      const entry = this.engine.getArtifactEntry(frameId)
      if (entry) {
        const write = await this.scheduleDebouncedWrite({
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
    input: {
      name: string
      value: string
      theme?: string
      baseHash?: string | null
      flush?: boolean
      clientId?: string
    },
  ): Promise<{ ok: boolean; tokens?: DesignToken[]; write?: DebouncedWriteResult; error?: string }> {
    const beforeCss =
      canvasId === DEFAULT_CANVAS_ID && this.engine
        ? existsSync(this.engine.tokensCssPath)
          ? readFileSync(this.engine.tokensCssPath, 'utf8')
          : this.engine.getTokensCss()
        : null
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

    if (canvasId === DEFAULT_CANVAS_ID && this.engine && out.cssChanged) {
      this.aiUndo.push(`Edit token ${input.name}`, new Map([[this.engine.tokensCssPath, beforeCss]]), {
        coalesceKey: `ui-edit:tokens:${canvasId}`,
        coalesceWindowMs: DEFAULT_UNDO_COALESCE_WINDOW_MS,
      })
      this.broadcastAiUndo()
    }

    const canvas = this.canvases.get(canvasId)
    const clientId = typeof input.clientId === 'string' && input.clientId.trim() ? input.clientId.trim() : undefined
    this.emitBroadcast(
      canvasId,
      {
        type: 'tokens',
        tokens: out.tokens,
        themes: canvas?.tokenThemes ?? [],
        actor: clientId ? { ...ENGINE_ACTOR, clientId } : ENGINE_ACTOR,
      },
      clientId,
    )

    if (canvasId === DEFAULT_CANVAS_ID && this.engine && this.debouncedWriter && out.cssChanged) {
      const write = await this.scheduleDebouncedWrite({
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

  private async applyAiSnapshot(
    snapshot: AiUndoSnapshot,
    direction: 'undo' | 'redo',
  ): Promise<{
    files: string[]
    durationMs: number
    aiUndo: AiUndoState
  }> {
    const t0 = performance.now()
    const now = Date.now()
    const canvas = this.canvases.get(DEFAULT_CANVAS_ID)
    const touchedFiles: string[] = []
    const flushes: Promise<void>[] = []
    let tokensChanged = false
    let layoutChanged = false
    const updatedFrames = new Set<string>()
    const deletedFrames = new Set<string>()
    const changedComponents = new Set<string>()
    const resolvedLayoutPath = this.layoutStore ? path.resolve(this.layoutStore.getFilePath()) : null

    const reverseMap = new Map<string, string | null>()
    for (const [absPath] of snapshot.files) {
      const resolved = path.resolve(absPath)
      if (resolvedLayoutPath && resolved === resolvedLayoutPath && this.layoutStore) {
        reverseMap.set(resolved, existsSync(resolved) ? readFileSync(resolved, 'utf8') : this.layoutStore.serialize())
      } else {
        reverseMap.set(resolved, existsSync(resolved) ? readFileSync(resolved, 'utf8') : null)
      }
    }
    if (direction === 'undo') {
      this.aiUndo.pushRedo(snapshot.intent, reverseMap)
    } else {
      this.aiUndo.pushUndoPreservingRedo(snapshot.intent, reverseMap)
    }

    for (const [absPath, targetContent] of snapshot.files) {
      touchedFiles.push(absPath)
      if (resolvedLayoutPath && path.resolve(absPath) === resolvedLayoutPath && this.layoutStore) {
        this.layoutStore.applyRawSnapshot(targetContent)
        layoutChanged = true
      } else if (this.engine) {
        const info = this.engine.reloadFromDiskFile(absPath, targetContent)
        if (info.kind === 'tokens') tokensChanged = true
        if (info.kind === 'component' && info.componentTag) changedComponents.add(info.componentTag)
        if (info.kind === 'artifact' && info.artifactId) {
          if (info.deleted) deletedFrames.add(info.artifactId)
          else updatedFrames.add(info.artifactId)
        }
      }

      if (targetContent === null) {
        this.engine?.recordSelfDelete(absPath)
        flushes.push(
          Promise.resolve().then(() => {
            rmSync(absPath, { force: true })
          }),
        )
      } else {
        this.engine?.recordSelfWrite(absPath, targetContent)
        flushes.push(flushFileToDisk(absPath, targetContent))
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

      for (const tag of changedComponents) {
        const synced = this.syncSingleComponentFromEngine(tag)
        this.emitBroadcast(DEFAULT_CANVAS_ID, {
          type: 'component',
          id: tag,
          component: synced ? wireComponent(synced) : null,
          actor: ENGINE_ACTOR,
        })
      }

      if (layoutChanged && this.layoutStore) {
        const changedLayoutFrames: Array<{ id: string; x: number; y: number }> = []
        const resizedLayoutFrames: Frame[] = []
        for (const frame of canvas.frames) {
          const restoredPos = this.layoutStore.getFramePosition(frame.id)
          if (!restoredPos) continue
          if (frame.x !== restoredPos.x || frame.y !== restoredPos.y) {
            frame.x = restoredPos.x
            frame.y = restoredPos.y
            changedLayoutFrames.push({ id: frame.id, x: frame.x, y: frame.y })
          }
          let resized = false
          if (restoredPos.width !== undefined && frame.width !== restoredPos.width) {
            frame.width = restoredPos.width
            resized = true
          }
          if (restoredPos.height !== undefined && frame.height !== restoredPos.height) {
            frame.height = restoredPos.height
            resized = true
          }
          if (resized) resizedLayoutFrames.push(frame)
        }
        this.emitBroadcast(DEFAULT_CANVAS_ID, {
          type: 'layout:updated',
          positions: this.getLayoutPositions(),
          frames: changedLayoutFrames,
        })
        for (const frame of resizedLayoutFrames) {
          this.emitBroadcast(DEFAULT_CANVAS_ID, {
            type: 'frame:updated',
            frame,
            actor: ENGINE_ACTOR,
          })
        }
      }
    }

    this.broadcastAiUndo()
    const durationMs = Number((performance.now() - t0).toFixed(3))
    await Promise.all(flushes)

    return {
      files: touchedFiles,
      durationMs,
      aiUndo: this.getAiUndoState(),
    }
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
    const out = await this.applyAiSnapshot(snapshot, 'undo')
    return {
      ok: true,
      revertedIntent: snapshot.intent,
      revertedFiles: out.files,
      durationMs: out.durationMs,
      aiUndo: out.aiUndo,
    }
  }

  async redoLastAiEdit(): Promise<{
    ok: boolean
    redoneIntent?: string
    appliedFiles: string[]
    durationMs: number
    aiUndo: AiUndoState
    error?: string
  }> {
    const snapshot = this.aiUndo.popRedo()
    if (!snapshot) {
      return {
        ok: false,
        appliedFiles: [],
        durationMs: 0,
        aiUndo: this.getAiUndoState(),
        error: 'No AI edits to redo.',
      }
    }
    const out = await this.applyAiSnapshot(snapshot, 'redo')
    return {
      ok: true,
      redoneIntent: snapshot.intent,
      appliedFiles: out.files,
      durationMs: out.durationMs,
      aiUndo: out.aiUndo,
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
    const expandedHtml =
      input.html && canvas.components?.length
        ? expandRoscoUseTagsInHtml(input.html, canvas.components).html
        : (input.html ?? '')
    const frameId = nanoid(10)
    const frame: Frame = {
      id: frameId,
      canvasId,
      pageId: targetPageId,
      name: input.name?.trim() || 'Frame',
      x: typeof input.x === 'number' && Number.isFinite(input.x) ? input.x : 120,
      y: typeof input.y === 'number' && Number.isFinite(input.y) ? input.y : 120,
      width: typeof input.width === 'number' && Number.isFinite(input.width) ? input.width : 640,
      height: typeof input.height === 'number' && Number.isFinite(input.height) ? input.height : 480,
      html: expandedHtml,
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

    if (canvasId === DEFAULT_CANVAS_ID && this.engine) {
      const htmlPath = path.join(this.engine.artifactsDir, `${frame.id}.html`)
      const snapshotMap = new Map<string, string | null>([[htmlPath, null]])
      const layoutPath = this.layoutStore ? path.resolve(this.layoutStore.getFilePath()) : null
      if (layoutPath) {
        snapshotMap.set(layoutPath, existsSync(layoutPath) ? readFileSync(layoutPath, 'utf8') : null)
      }
      this.aiUndo.push(`Create ${frame.name}`, snapshotMap)
      this.broadcastAiUndo()
      this.engine.upsertArtifactHtml(frame.id, expandedHtml)
      this.layoutStore?.setPosition(frame.id, { x: frame.x, y: frame.y }, true)
    }

    dispatchWebhookEvent(this.workspaceRoot, 'frame.created', {
      frameId: frame.id,
      name: frame.name,
      canvasId,
      width: frame.width,
      height: frame.height,
    })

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
    const hasBoxChange =
      (typeof patch.x === 'number' && Number.isFinite(patch.x) && patch.x !== frame.x) ||
      (typeof patch.y === 'number' && Number.isFinite(patch.y) && patch.y !== frame.y) ||
      (typeof patch.width === 'number' && Number.isFinite(patch.width) && patch.width !== frame.width) ||
      (typeof patch.height === 'number' && Number.isFinite(patch.height) && patch.height !== frame.height)
    if (canvasId === DEFAULT_CANVAS_ID && this.layoutStore && hasBoxChange) {
      const layoutPath = path.resolve(this.layoutStore.getFilePath())
      const beforeLayout = existsSync(layoutPath) ? readFileSync(layoutPath, 'utf8') : null
      this.aiUndo.push(`Resize or move ${frame.name}`, new Map([[layoutPath, beforeLayout]]), {
        coalesceKey: `ui-layout:${frameId}`,
        coalesceWindowMs: DEFAULT_UNDO_COALESCE_WINDOW_MS,
      })
      this.broadcastAiUndo()
    }
    if (typeof patch.x === 'number' && Number.isFinite(patch.x)) frame.x = patch.x
    if (typeof patch.y === 'number' && Number.isFinite(patch.y)) frame.y = patch.y
    if (typeof patch.width === 'number' && Number.isFinite(patch.width)) frame.width = patch.width
    if (typeof patch.height === 'number' && Number.isFinite(patch.height)) frame.height = patch.height
    if (canvasId === DEFAULT_CANVAS_ID && this.layoutStore && hasBoxChange) {
      this.layoutStore.setPosition(frameId, { x: frame.x, y: frame.y, width: frame.width, height: frame.height }, true)
    }
    if (patch.html !== undefined) {
      const prevHtml = frame.html
      if (canvasId === DEFAULT_CANVAS_ID && this.engine?.getArtifact(frameId) && patch.html !== prevHtml) {
        const artifact = this.engine.getArtifact(frameId)!
        const beforeContent = existsSync(artifact.htmlPath) ? readFileSync(artifact.htmlPath, 'utf8') : prevHtml
        this.aiUndo.push(`Edit ${frame.name}`, new Map([[artifact.htmlPath, beforeContent]]), {
          coalesceKey: `ui-frame:${frameId}`,
          coalesceWindowMs: DEFAULT_UNDO_COALESCE_WINDOW_MS,
        })
        this.broadcastAiUndo()
      }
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

  deleteFrame(frameId: string, intent?: string): { canvasId: string; frame: Frame; deletedPath?: string } | undefined {
    const canvasId = this.frameIndex.get(frameId)
    if (!canvasId) return undefined
    const canvas = this.canvases.get(canvasId)
    if (!canvas) return undefined
    const index = canvas.frames.findIndex((frame) => frame.id === frameId)
    if (index === -1) return undefined
    const [removed] = canvas.frames.splice(index, 1)
    this.frameIndex.delete(frameId)
    canvas.updatedAt = Date.now()
    let deletedPath: string | undefined
    if (canvasId === DEFAULT_CANVAS_ID && this.engine && removed) {
      const entry = this.engine.getArtifactEntry(frameId)
      if (entry) {
        deletedPath = entry.artifact.htmlPath
        const beforeHtml = existsSync(entry.artifact.htmlPath)
          ? readFileSync(entry.artifact.htmlPath, 'utf8')
          : removed.html
        const snapshotMap = new Map<string, string | null>([[entry.artifact.htmlPath, beforeHtml]])
        const layoutPath = this.layoutStore ? path.resolve(this.layoutStore.getFilePath()) : null
        if (layoutPath) {
          snapshotMap.set(layoutPath, existsSync(layoutPath) ? readFileSync(layoutPath, 'utf8') : null)
        }
        const undoLabel = intent?.trim() || `Delete ${removed.name}`
        this.aiUndo.push(undoLabel, snapshotMap)
        this.broadcastAiUndo()

        this.engine.deleteFileImmediate(entry.artifact.htmlPath)
        this.engine.reloadFromDiskFile(entry.artifact.htmlPath, null)
      }
      this.layoutStore?.removeArtifact(frameId, true)
    }
    return removed ? { canvasId, frame: removed, ...(deletedPath ? { deletedPath } : {}) } : undefined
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
        this.aiUndo.push(intent, snapshotMap, {
          coalesceKey: `tokens:${intent.trim()}`,
          coalesceWindowMs: DEFAULT_UNDO_COALESCE_WINDOW_MS,
        })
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
      let cssChanged = false
      if (canvasId === DEFAULT_CANVAS_ID && this.engine) {
        this.engine.stageDeleteToken(name)
        cssChanged = true
        if (syncWrite) {
          this.engine.writeFileSafe(this.engine.tokensCssPath, this.engine.getTokensCss())
        }
      }
      return { result: { name, result: 'deleted' }, tokens: canvas.tokens, cssChanged }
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
      if (nextName !== name) {
        this.engine.stageRenameToken(name, nextName)
      }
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
    if (
      canvasId === DEFAULT_CANVAS_ID &&
      this.engine &&
      out.cssChanged &&
      (out.result.result === 'updated' || out.result.result === 'deleted')
    ) {
      if (intent && intent.trim()) {
        const snapshotMap = new Map<string, string | null>([[this.engine.tokensCssPath, beforeCss]])
        this.aiUndo.push(intent, snapshotMap, {
          coalesceKey: `tokens:${intent.trim()}`,
          coalesceWindowMs: DEFAULT_UNDO_COALESCE_WINDOW_MS,
        })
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

  async deleteTokenAsync(
    canvasId: string,
    nameInput: string,
    intent?: string,
  ): Promise<{ ok: boolean; tokens: DesignToken[]; message?: string } | undefined> {
    const out = await this.setTokenAsync(canvasId, nameInput, { delete: true }, intent)
    if (!out) return undefined
    return {
      ok: out.result.result === 'deleted',
      tokens: out.tokens,
      ...(out.result.result === 'error' && out.result.message ? { message: out.result.message } : {}),
    }
  }

  /**
   * Delete multiple tokens or purge all artwork tokens in `design-system/tokens.css`
   * atomically with a single `AiUndoRingBuffer` snapshot.
   */
  async deleteTokensAsync(
    canvasId: string,
    opts: { names?: readonly string[]; purgeAll?: boolean; intent?: string },
  ): Promise<{ ok: boolean; deleted: string[]; tokens: DesignToken[]; message?: string } | undefined> {
    const canvas = this.canvases.get(canvasId)
    if (!canvas) return undefined
    const tokens = [...(canvas.tokens ?? [])]

    const targetNames: string[] = opts.purgeAll
      ? tokens.map((t) => t.name)
      : Array.from(
          new Set(
            (opts.names ?? [])
              .map((n) => normalizeTokenName(n))
              .filter((n) => n.length > 0 && tokens.some((t) => t.name === n)),
          ),
        )

    if (targetNames.length === 0) {
      return { ok: true, deleted: [], tokens }
    }

    const targetSet = new Set(targetNames)
    for (const token of tokens) {
      if (targetSet.has(token.name)) continue
      const baseAlias = aliasOf(token.value)
      if (baseAlias && targetSet.has(baseAlias)) {
        return {
          ok: false,
          deleted: [],
          tokens,
          message: `${token.name} aliases ${baseAlias}`,
        }
      }
      for (const themeVal of Object.values(token.themes ?? {})) {
        const themeAlias = aliasOf(themeVal)
        if (themeAlias && targetSet.has(themeAlias)) {
          return {
            ok: false,
            deleted: [],
            tokens,
            message: `${token.name} aliases ${themeAlias}`,
          }
        }
      }
    }

    const beforeCss =
      canvasId === DEFAULT_CANVAS_ID && this.engine
        ? existsSync(this.engine.tokensCssPath)
          ? readFileSync(this.engine.tokensCssPath, 'utf8')
          : null
        : null

    canvas.tokens = sortTokens(tokens.filter((t) => !targetSet.has(t.name)))
    canvas.updatedAt = Date.now()

    if (canvasId === DEFAULT_CANVAS_ID && this.engine) {
      for (const name of targetNames) {
        this.engine.stageDeleteToken(name)
      }
      if (opts.intent && opts.intent.trim()) {
        const snapshotMap = new Map<string, string | null>([[this.engine.tokensCssPath, beforeCss]])
        this.aiUndo.push(opts.intent, snapshotMap, {
          coalesceKey: `tokens:${opts.intent.trim()}`,
          coalesceWindowMs: DEFAULT_UNDO_COALESCE_WINDOW_MS,
        })
        this.broadcastAiUndo()
      }
      await this.engine.writeFileImmediate(this.engine.tokensCssPath, this.engine.getTokensCss())
    }

    return { ok: true, deleted: targetNames, tokens: canvas.tokens }
  }

  private syncComponentsFromEngine(): void {
    const canvas = this.canvases.get(DEFAULT_CANVAS_ID)
    if (!canvas || !this.engine) return
    const list: ComponentDef[] = []
    for (const [tag, rawHtml] of this.engine.getComponents()) {
      try {
        list.push(parseComponentFile(tag, rawHtml, canvas.frames))
      } catch {
        /* ignore malformed component files */
      }
    }
    canvas.components = list
  }

  private syncSingleComponentFromEngine(tag: string): ComponentDef | null {
    const canvas = this.canvases.get(DEFAULT_CANVAS_ID)
    if (!canvas || !this.engine) return null
    const cleanTag = tag.toLowerCase()
    const rawHtml = this.engine.getComponents().get(cleanTag)
    const current = [...(canvas.components ?? [])].filter((c) => c.id !== cleanTag)
    if (rawHtml === undefined) {
      canvas.components = current
      canvas.updatedAt = Date.now()
      return null
    }
    const parsed = parseComponentFile(cleanTag, rawHtml, canvas.frames)
    current.push(parsed)
    canvas.components = current
    canvas.updatedAt = Date.now()
    return parsed
  }

  listComponents(canvasId: string): ComponentInfoOut[] {
    const canvas = this.canvases.get(canvasId)
    if (!canvas) return []
    return buildComponentInfos(canvas.components ?? [], canvas.frames)
  }

  getComponentPreview(
    canvasId: string,
    componentId: string,
  ): { html: string; width: number; height: number; variants: number } | null {
    const canvas = this.canvases.get(canvasId)
    if (!canvas) return null
    const def = (canvas.components ?? []).find((c) => c.id === componentId.toLowerCase())
    if (!def) return null
    const tokensCss = this.engine?.getTokensCss() ?? ''
    const map = this.engine?.getComponents() ?? new Map<string, string>()
    return renderComponentPreviewHtml(def, tokensCss, map)
  }

  async createComponentAsync(
    canvasId: string,
    input: { name: string; frameId: string; element: string; description?: string },
  ): Promise<{ component: WireComponentDef; frames: Frame[] }> {
    const canvas = this.canvases.get(canvasId)
    if (!canvas) throw new Error('Canvas not found.')
    const frame = canvas.frames.find((f) => f.id === input.frameId)
    if (!frame) throw new Error(`Frame "${input.frameId}" not found.`)

    const existingSlugs = new Set((canvas.components ?? []).map((c) => c.id))
    const slug = slugifyComponentName(input.name, existingSlugs)
    const { def, fileHtml, updatedFrameHtml } = extractComponentFromFrameHtml({
      name: input.name,
      slug,
      frameHtml: frame.html,
      selector: input.element,
      description: input.description,
      frameId: frame.id,
    })

    const nextComponents = [...(canvas.components ?? []).filter((c) => c.id !== def.id), def]
    canvas.components = nextComponents
    frame.html = updatedFrameHtml
    frame.updatedAt = Date.now()
    frame.updatedBy = DEFAULT_ACTOR_NAME
    canvas.updatedAt = frame.updatedAt

    if (canvasId === DEFAULT_CANVAS_ID && this.engine) {
      const compPath = this.engine.getComponentPath(def.id)
      const artifact = this.engine.getArtifact(frame.id)
      const snapshotMap = new Map<string, string | null>([
        [compPath, existsSync(compPath) ? readFileSync(compPath, 'utf8') : null],
      ])
      if (artifact) {
        snapshotMap.set(
          artifact.htmlPath,
          existsSync(artifact.htmlPath) ? readFileSync(artifact.htmlPath, 'utf8') : null,
        )
      }
      this.aiUndo.push(`Create component ${def.name}`, snapshotMap)
      this.broadcastAiUndo()

      const { flushPromise: compFlush } = this.engine.upsertComponentImmediate(def.id, fileHtml)
      if (artifact) {
        const updatedArt = this.engine.upsertArtifactHtmlImmediate(frame.id, updatedFrameHtml)
        await Promise.all([compFlush, updatedArt?.flushPromise ?? Promise.resolve()])
      } else {
        await compFlush
      }
    }

    const wire = wireComponent(def)
    this.emitBroadcast(canvasId, { type: 'component', id: def.id, component: wire, actor: ENGINE_ACTOR })
    this.emitBroadcast(canvasId, { type: 'frame:updated', frame, actor: ENGINE_ACTOR })
    return { component: wire, frames: [frame] }
  }

  async updateComponentAsync(
    canvasId: string,
    componentId: string,
    patch: { name?: string; description?: string; props?: ComponentProp[] },
  ): Promise<{
    component: WireComponentDef
    impact: {
      instances: number
      frames: { id: string; name: string; instances: number; approved: boolean }[]
      approvals_affected: number
    }
  } | null> {
    const canvas = this.canvases.get(canvasId)
    if (!canvas) return null
    const cleanId = componentId.toLowerCase()
    const list = [...(canvas.components ?? [])]
    const idx = list.findIndex((c) => c.id === cleanId)
    if (idx === -1) return null

    const existing = list[idx]!
    const next: ComponentDef = {
      ...existing,
      ...(patch.name !== undefined && patch.name.trim() ? { name: patch.name.trim() } : {}),
      ...(patch.description !== undefined ? { description: patch.description } : {}),
      ...(patch.props !== undefined ? { props: patch.props } : {}),
      rev: existing.rev + 1,
      updatedAt: Date.now(),
      updatedBy: DEFAULT_ACTOR_NAME,
    }
    list[idx] = next
    canvas.components = list
    canvas.updatedAt = next.updatedAt

    if (canvasId === DEFAULT_CANVAS_ID && this.engine) {
      const compPath = this.engine.getComponentPath(next.id)
      const before = existsSync(compPath) ? readFileSync(compPath, 'utf8') : null
      this.aiUndo.push(`Update component ${next.name}`, new Map([[compPath, before]]))
      this.broadcastAiUndo()
      const fileHtml = serializeComponentFile(next)
      await this.engine.upsertComponentImmediate(next.id, fileHtml).flushPromise
    }

    const wire = wireComponent(next)
    this.emitBroadcast(canvasId, { type: 'component', id: next.id, component: wire, actor: ENGINE_ACTOR })
    const info = buildComponentInfos([next], canvas.frames)[0]
    return {
      component: wire,
      impact: {
        instances: info?.instances ?? 0,
        frames: info?.usage_by_frame ?? [],
        approvals_affected: info?.usage_by_frame.filter((f) => f.approved).length ?? 0,
      },
    }
  }

  async deleteComponentAsync(
    canvasId: string,
    componentId: string,
  ): Promise<{ deleted: string; instances_kept: number; frames: number } | null> {
    const canvas = this.canvases.get(canvasId)
    if (!canvas) return null
    const cleanId = componentId.toLowerCase()
    const list = [...(canvas.components ?? [])]
    const idx = list.findIndex((c) => c.id === cleanId)
    if (idx === -1) return null

    const existing = list[idx]!
    const info = buildComponentInfos([existing], canvas.frames)[0]
    const instancesKept = info?.instances ?? 0
    const frameCount = info?.usage_by_frame.length ?? 0

    const deletedDef: ComponentDef = {
      ...existing,
      status: 'deleted',
      deletedAt: Date.now(),
      deletedBy: DEFAULT_ACTOR_NAME,
      updatedAt: Date.now(),
    }
    list[idx] = deletedDef
    canvas.components = list
    canvas.updatedAt = deletedDef.updatedAt

    if (canvasId === DEFAULT_CANVAS_ID && this.engine) {
      const compPath = this.engine.getComponentPath(deletedDef.id)
      const before = existsSync(compPath) ? readFileSync(compPath, 'utf8') : null
      this.aiUndo.push(`Delete component ${deletedDef.name}`, new Map([[compPath, before]]))
      this.broadcastAiUndo()
      await this.engine.upsertComponentImmediate(deletedDef.id, serializeComponentFile(deletedDef)).flushPromise
    }

    const wire = wireComponent(deletedDef)
    this.emitBroadcast(canvasId, { type: 'component', id: deletedDef.id, component: wire, actor: ENGINE_ACTOR })
    return { deleted: deletedDef.id, instances_kept: instancesKept, frames: frameCount }
  }

  async undeleteComponentAsync(
    canvasId: string,
    componentId: string,
  ): Promise<{ component: WireComponentDef; main: 'kept' | 'written' | 'none' } | null> {
    const canvas = this.canvases.get(canvasId)
    if (!canvas) return null
    const cleanId = componentId.toLowerCase()
    const list = [...(canvas.components ?? [])]
    const idx = list.findIndex((c) => c.id === cleanId)
    if (idx === -1) return null

    const existing = list[idx]!
    const { status: _s, deletedAt: _da, deletedBy: _db, ...rest } = existing
    const restored: ComponentDef = {
      ...rest,
      status: 'active',
      updatedAt: Date.now(),
    }
    list[idx] = restored
    canvas.components = list
    canvas.updatedAt = restored.updatedAt

    if (canvasId === DEFAULT_CANVAS_ID && this.engine) {
      const compPath = this.engine.getComponentPath(restored.id)
      const before = existsSync(compPath) ? readFileSync(compPath, 'utf8') : null
      this.aiUndo.push(`Restore component ${restored.name}`, new Map([[compPath, before]]))
      this.broadcastAiUndo()
      await this.engine.upsertComponentImmediate(restored.id, serializeComponentFile(restored)).flushPromise
    }

    const wire = wireComponent(restored)
    this.emitBroadcast(canvasId, { type: 'component', id: restored.id, component: wire, actor: ENGINE_ACTOR })
    const mainExists = Boolean(restored.mainFrameId && canvas.frames.some((f) => f.id === restored.mainFrameId))
    return { component: wire, main: mainExists ? 'kept' : 'none' }
  }

  async insertComponentInstanceAsync(
    frameId: string,
    input: { component: string; props?: Record<string, string>; target?: string; position?: string },
  ): Promise<{ frame: Frame; instanceId: string }> {
    const canvasId = this.frameIndex.get(frameId)
    if (!canvasId) throw new Error(`Frame "${frameId}" not found.`)
    const canvas = this.canvases.get(canvasId)
    const frame = canvas?.frames.find((f) => f.id === frameId)
    if (!canvas || !frame) throw new Error(`Frame "${frameId}" not found.`)

    const def = (canvas.components ?? []).find((c) => c.id === input.component.toLowerCase() && c.status !== 'deleted')
    if (!def) throw new Error(`Component "${input.component}" not found.`)

    const { updatedFrameHtml, instanceId } = insertComponentInstanceInHtml({
      frameHtml: frame.html,
      def,
      targetSelector: input.target,
      position: input.position,
      props: input.props,
    })

    if (canvasId === DEFAULT_CANVAS_ID && this.engine) {
      const artifact = this.engine.getArtifact(frameId)
      if (artifact) {
        const before = existsSync(artifact.htmlPath) ? readFileSync(artifact.htmlPath, 'utf8') : frame.html
        this.aiUndo.push(`Insert ${def.name} instance`, new Map([[artifact.htmlPath, before]]))
        this.broadcastAiUndo()
        const updated = this.engine.upsertArtifactHtmlImmediate(frameId, updatedFrameHtml)
        if (updated) {
          await updated.flushPromise
        }
      }
    }

    frame.html = updatedFrameHtml
    frame.updatedAt = Date.now()
    frame.updatedBy = DEFAULT_ACTOR_NAME
    canvas.updatedAt = frame.updatedAt
    this.emitBroadcast(canvasId, { type: 'frame:updated', frame, actor: ENGINE_ACTOR })
    return { frame, instanceId }
  }

  async changeComponentInstancesAsync(
    frameId: string,
    changes: readonly InstanceChangePayload[],
  ): Promise<{ frame: Frame; missing: string[] }> {
    const canvasId = this.frameIndex.get(frameId)
    if (!canvasId) throw new Error(`Frame "${frameId}" not found.`)
    const canvas = this.canvases.get(canvasId)
    const frame = canvas?.frames.find((f) => f.id === frameId)
    if (!canvas || !frame) throw new Error(`Frame "${frameId}" not found.`)

    const { updatedFrameHtml, missing } = changeComponentInstancesInHtml({
      frameHtml: frame.html,
      defs: canvas.components ?? [],
      changes,
    })

    if (updatedFrameHtml !== frame.html) {
      if (canvasId === DEFAULT_CANVAS_ID && this.engine) {
        const artifact = this.engine.getArtifact(frameId)
        if (artifact) {
          const before = existsSync(artifact.htmlPath) ? readFileSync(artifact.htmlPath, 'utf8') : frame.html
          this.aiUndo.push('Update component instance', new Map([[artifact.htmlPath, before]]))
          this.broadcastAiUndo()
          const updated = this.engine.upsertArtifactHtmlImmediate(frameId, updatedFrameHtml)
          if (updated) {
            await updated.flushPromise
          }
        }
      }
      frame.html = updatedFrameHtml
      frame.updatedAt = Date.now()
      frame.updatedBy = DEFAULT_ACTOR_NAME
      canvas.updatedAt = frame.updatedAt
      this.emitBroadcast(canvasId, { type: 'frame:updated', frame, actor: ENGINE_ACTOR })
    }

    return { frame, missing }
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
