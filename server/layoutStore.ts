import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { flushFileToDisk } from '../packages/design-engine/src/fastIo.ts'

export interface LayoutPosition {
  x: number
  y: number
  width?: number
  height?: number
}

export interface PlacedArtboardBox {
  id: string
  x: number
  y: number
  width: number
  height: number
}

export const LAYOUT_AUTO_GAP = 80
export const LAYOUT_AUTO_MAX_COLS = 4
export const LAYOUT_AUTO_MAX_ROW_SPAN = 4200
export const DEFAULT_ARTBOARD_WIDTH = 960
export const DEFAULT_ARTBOARD_HEIGHT = 640
const LAYOUT_DEBOUNCE_MS = 80

export type ArrangeArtifactsMode = 'grid' | 'row' | 'column' | 'positions'

export interface ArrangeArtifactPositionInput {
  artifactId: string
  x: number
  y: number
}

export interface ArrangeArtifactsInput {
  mode: ArrangeArtifactsMode
  artifactIds?: readonly string[]
  columns?: number
  gap?: number
  positions?: readonly ArrangeArtifactPositionInput[]
}

/** Canonical `.canvas/layout.json` key for an artifact id. */
export function layoutKeyForArtifact(idOrKey: string): string {
  const trimmed = idOrKey.trim().replace(/\\/g, '/')
  if (!trimmed) return ''
  if (trimmed.startsWith('artifacts/') && trimmed.endsWith('.html')) {
    return trimmed
  }
  const withoutPrefix = trimmed.replace(/^(?:design-system\/)?artifacts\//, '')
  const baseId = withoutPrefix.endsWith('.html') ? withoutPrefix.slice(0, -'.html'.length) : withoutPrefix
  return `artifacts/${baseId}.html`
}

/** Extract artifact id from a `.canvas/layout.json` key. */
export function artifactIdFromLayoutKey(key: string): string {
  const normalized = layoutKeyForArtifact(key)
  return normalized.slice('artifacts/'.length, -'.html'.length)
}

/**
 * Compute next zero-config auto-placement `{ x, y }` using neat grid-wrapped rows
 * (up to `LAYOUT_AUTO_MAX_COLS` artboards or `LAYOUT_AUTO_MAX_ROW_SPAN` px per row)
 * instead of stretching infinitely along `y = 0`.
 */
export function computeAutoPlacement(
  placed: ReadonlyArray<{ x: number; y?: number; width: number; height?: number }>,
): LayoutPosition {
  if (placed.length === 0) {
    return { x: 0, y: 0 }
  }
  const normalized = placed.map((a) => ({
    x: a.x,
    y: typeof a.y === 'number' && Number.isFinite(a.y) ? a.y : 0,
    width: a.width > 0 ? a.width : DEFAULT_ARTBOARD_WIDTH,
    height:
      typeof a.height === 'number' && Number.isFinite(a.height) && a.height > 0 ? a.height : DEFAULT_ARTBOARD_HEIGHT,
  }))

  const bottomRowAnchorY = Math.max(...normalized.map((a) => a.y))
  const rowTolerance = 200
  const bottomRow = normalized.filter((a) => Math.abs(a.y - bottomRowAnchorY) <= rowTolerance)
  const minAllX = Math.min(...normalized.map((a) => a.x))
  const rowMinX = Math.min(...bottomRow.map((a) => a.x))
  const rowMaxRight = Math.max(...bottomRow.map((a) => a.x + a.width))
  const rowSpan = rowMaxRight - rowMinX

  if (bottomRow.length < LAYOUT_AUTO_MAX_COLS && rowSpan < LAYOUT_AUTO_MAX_ROW_SPAN) {
    return {
      x: Math.round(rowMaxRight + LAYOUT_AUTO_GAP),
      y: Math.round(bottomRowAnchorY),
    }
  }

  const maxBottom = Math.max(...normalized.map((a) => a.y + a.height))
  return {
    x: Math.round(Number.isFinite(minAllX) ? minAllX : 0),
    y: Math.round(maxBottom + LAYOUT_AUTO_GAP),
  }
}

/** Compute deterministic rearranged `{ id, x, y }` coordinates for a canvas layout. */
export function computeArrangedPositions(
  frames: ReadonlyArray<PlacedArtboardBox>,
  input: ArrangeArtifactsInput,
): Array<{ id: string; x: number; y: number }> {
  if (frames.length === 0) return []
  const byId = new Map(frames.map((f) => [f.id, f]))
  const gap =
    typeof input.gap === 'number' && Number.isFinite(input.gap) && input.gap >= 0
      ? Math.round(input.gap)
      : LAYOUT_AUTO_GAP

  if (input.mode === 'positions') {
    const out: Array<{ id: string; x: number; y: number }> = []
    for (const pos of input.positions ?? []) {
      const target = byId.get(pos.artifactId)
      if (!target) continue
      if (!Number.isFinite(pos.x) || !Number.isFinite(pos.y)) continue
      out.push({ id: target.id, x: Math.round(pos.x), y: Math.round(pos.y) })
    }
    return out
  }

  const requestedIds = Array.isArray(input.artifactIds) && input.artifactIds.length > 0 ? input.artifactIds : null
  const targets: PlacedArtboardBox[] = requestedIds
    ? requestedIds.map((id) => byId.get(id)).filter((f): f is PlacedArtboardBox => Boolean(f))
    : [...frames].sort((a, b) => (a.y !== b.y ? a.y - b.y : a.x !== b.x ? a.x - b.x : a.id.localeCompare(b.id)))

  if (targets.length === 0) return []

  const originX = requestedIds ? Math.round(Math.min(...targets.map((f) => f.x))) : 0
  const originY = requestedIds ? Math.round(Math.min(...targets.map((f) => f.y))) : 0

  if (input.mode === 'row') {
    let cursorX = originX
    return targets.map((f) => {
      const x = cursorX
      cursorX += Math.round(f.width) + gap
      return { id: f.id, x, y: originY }
    })
  }

  if (input.mode === 'column') {
    let cursorY = originY
    return targets.map((f) => {
      const y = cursorY
      cursorY += Math.round(f.height) + gap
      return { id: f.id, x: originX, y }
    })
  }

  // mode === 'grid'
  const columns =
    typeof input.columns === 'number' && Number.isFinite(input.columns) && input.columns >= 1
      ? Math.min(targets.length, Math.max(1, Math.round(input.columns)))
      : Math.min(LAYOUT_AUTO_MAX_COLS, Math.max(1, Math.ceil(Math.sqrt(targets.length))))

  const rowCount = Math.ceil(targets.length / columns)
  const colWidths = Array.from({ length: columns }, (_, c) =>
    Math.max(
      0,
      ...targets.filter((_, idx) => idx % columns === c).map((f) => Math.round(f.width || DEFAULT_ARTBOARD_WIDTH)),
    ),
  )
  const rowHeights = Array.from({ length: rowCount }, (_, r) =>
    Math.max(
      0,
      ...targets
        .filter((_, idx) => Math.floor(idx / columns) === r)
        .map((f) => Math.round(f.height || DEFAULT_ARTBOARD_HEIGHT)),
    ),
  )

  return targets.map((f, idx) => {
    const c = idx % columns
    const r = Math.floor(idx / columns)
    const x = originX + colWidths.slice(0, c).reduce((acc, w) => acc + w + gap, 0)
    const y = originY + rowHeights.slice(0, r).reduce((acc, h) => acc + h + gap, 0)
    return { id: f.id, x, y }
  })
}

function isValidCoord(val: unknown): val is number {
  return typeof val === 'number' && Number.isFinite(val)
}

function isPositiveDim(val: unknown): val is number {
  return typeof val === 'number' && Number.isFinite(val) && val > 0
}

export function parseLayoutJson(rawText: string): Record<string, LayoutPosition> {
  const out: Record<string, LayoutPosition> = {}
  let parsed: unknown
  try {
    parsed = JSON.parse(rawText) as unknown
  } catch {
    return out
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return out
  }
  for (const [rawKey, val] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof val !== 'object' || val === null || Array.isArray(val)) continue
    const rec = val as Record<string, unknown>
    if (!isValidCoord(rec.x) || !isValidCoord(rec.y)) continue
    const key = layoutKeyForArtifact(rawKey)
    if (!key) continue
    out[key] = {
      x: rec.x,
      y: rec.y,
      ...(isPositiveDim(rec.width) ? { width: rec.width } : {}),
      ...(isPositiveDim(rec.height) ? { height: rec.height } : {}),
    }
  }
  return out
}

export class LayoutStore {
  readonly workspaceRoot: string
  readonly filePath: string
  private positions: Record<string, LayoutPosition> = {}
  private flushTimer: ReturnType<typeof setTimeout> | null = null
  private pendingFlush: Promise<void> = Promise.resolve()
  private closed = false

  constructor(workspaceRoot: string) {
    this.workspaceRoot = path.resolve(workspaceRoot)
    this.filePath = path.join(this.workspaceRoot, '.canvas', 'layout.json')
    this.reloadFromDisk()
  }

  getFilePath(): string {
    return this.filePath
  }

  reloadFromDisk(): Record<string, LayoutPosition> {
    if (!existsSync(this.filePath)) {
      this.positions = {}
      return this.getPositions()
    }
    try {
      const raw = readFileSync(this.filePath, 'utf8')
      this.positions = parseLayoutJson(raw)
    } catch {
      this.positions = {}
    }
    return this.getPositions()
  }

  /** Replace in-memory positions immediately from a raw snapshot string (used by < 1 ms AiUndo rollback). */
  applyRawSnapshot(raw: string | null): Record<string, LayoutPosition> {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer)
      this.flushTimer = null
    }
    this.positions = raw === null ? {} : parseLayoutJson(raw)
    return this.getPositions()
  }

  getPositions(): Record<string, LayoutPosition> {
    const copy: Record<string, LayoutPosition> = {}
    for (const [k, v] of Object.entries(this.positions)) {
      copy[k] = { x: v.x, y: v.y }
    }
    return copy
  }

  getFramePosition(artifactId: string): LayoutPosition | undefined {
    const key = layoutKeyForArtifact(artifactId)
    const entry = key ? this.positions[key] : undefined
    return entry
      ? {
          x: entry.x,
          y: entry.y,
          ...(entry.width !== undefined ? { width: entry.width } : {}),
          ...(entry.height !== undefined ? { height: entry.height } : {}),
        }
      : undefined
  }

  setPosition(artifactId: string, pos: LayoutPosition, schedule = true): void {
    const key = layoutKeyForArtifact(artifactId)
    if (!key || !isValidCoord(pos.x) || !isValidCoord(pos.y)) return
    const existing = this.positions[key]
    const nextWidth = isPositiveDim(pos.width) ? pos.width : existing?.width
    const nextHeight = isPositiveDim(pos.height) ? pos.height : existing?.height
    if (
      existing &&
      existing.x === pos.x &&
      existing.y === pos.y &&
      existing.width === nextWidth &&
      existing.height === nextHeight
    ) {
      return
    }
    this.positions[key] = {
      x: pos.x,
      y: pos.y,
      ...(nextWidth !== undefined ? { width: nextWidth } : {}),
      ...(nextHeight !== undefined ? { height: nextHeight } : {}),
    }
    if (schedule) this.scheduleFlush()
  }

  setPositions(updates: Readonly<Record<string, LayoutPosition>>, schedule = true): Record<string, LayoutPosition> {
    let changed = false
    for (const [rawKey, pos] of Object.entries(updates)) {
      const key = layoutKeyForArtifact(rawKey)
      if (!key || !isValidCoord(pos.x) || !isValidCoord(pos.y)) continue
      const existing = this.positions[key]
      const nextWidth = isPositiveDim(pos.width) ? pos.width : existing?.width
      const nextHeight = isPositiveDim(pos.height) ? pos.height : existing?.height
      if (
        !existing ||
        existing.x !== pos.x ||
        existing.y !== pos.y ||
        existing.width !== nextWidth ||
        existing.height !== nextHeight
      ) {
        this.positions[key] = {
          x: pos.x,
          y: pos.y,
          ...(nextWidth !== undefined ? { width: nextWidth } : {}),
          ...(nextHeight !== undefined ? { height: nextHeight } : {}),
        }
        changed = true
      }
    }
    if (changed && schedule) this.scheduleFlush()
    return this.getPositions()
  }

  removeArtifact(artifactId: string, schedule = true): boolean {
    const key = layoutKeyForArtifact(artifactId)
    if (!key || !(key in this.positions)) return false
    delete this.positions[key]
    if (schedule) this.scheduleFlush()
    return true
  }

  pruneToArtifactIds(validArtifactIds: Iterable<string>, schedule = true): boolean {
    const validKeys = new Set<string>()
    for (const id of validArtifactIds) {
      const key = layoutKeyForArtifact(id)
      if (key) validKeys.add(key)
    }
    let changed = false
    for (const key of Object.keys(this.positions)) {
      if (!validKeys.has(key)) {
        delete this.positions[key]
        changed = true
      }
    }
    if (changed && schedule) this.scheduleFlush()
    return changed
  }

  /**
   * Resolve `{ x, y }` for a list of artifacts, preserving persisted coordinates
   * (including negative coordinates), pruning stale entries, and auto-placing any
   * unmapped artifacts at `maxRight + 80` from fixed `(0, 0)` origin.
   */
  reconcileArtifacts(
    artifacts: ReadonlyArray<{ id: string; width?: number; height?: number }>,
    schedule = true,
  ): PlacedArtboardBox[] {
    const validIds = artifacts.map((a) => a.id)
    let dirty = this.pruneToArtifactIds(validIds, false)

    const placed: PlacedArtboardBox[] = []
    const unplaced: Array<{ id: string; width: number; height: number }> = []

    for (const art of artifacts) {
      const width = isValidCoord(art.width) ? art.width : DEFAULT_ARTBOARD_WIDTH
      const height = isValidCoord(art.height) ? art.height : DEFAULT_ARTBOARD_HEIGHT
      const existing = this.getFramePosition(art.id)
      if (existing) {
        placed.push({
          id: art.id,
          x: existing.x,
          y: existing.y,
          width: existing.width ?? width,
          height: existing.height ?? height,
        })
      } else {
        unplaced.push({ id: art.id, width, height })
      }
    }

    for (const art of unplaced) {
      const pos = computeAutoPlacement(placed)
      const key = layoutKeyForArtifact(art.id)
      if (key) {
        this.positions[key] = pos
        dirty = true
      }
      placed.push({ id: art.id, x: pos.x, y: pos.y, width: art.width, height: art.height })
    }

    if (dirty && schedule) {
      this.scheduleFlush()
    }

    // Return in the caller's artifact order.
    const byId = new Map(placed.map((p) => [p.id, p]))
    return artifacts.map((art) => byId.get(art.id)!)
  }

  /** Ensure a single newly discovered artifact has a coordinate without shifting existing ones. */
  ensureArtifactPlaced(
    artifactId: string,
    existingPlaced: ReadonlyArray<{ id?: string; x: number; y?: number; width: number; height?: number }>,
    schedule = true,
  ): LayoutPosition {
    const existing = this.getFramePosition(artifactId)
    if (existing) return existing
    const others = existingPlaced.filter((p) => p.id !== artifactId)
    const pos = computeAutoPlacement(others)
    this.setPosition(artifactId, pos, schedule)
    return pos
  }

  serialize(): string {
    const sorted: Record<string, LayoutPosition> = {}
    for (const key of Object.keys(this.positions).sort()) {
      sorted[key] = this.positions[key]!
    }
    return JSON.stringify(sorted, null, 2) + '\n'
  }

  scheduleFlush(): void {
    if (this.closed) return
    if (this.flushTimer) clearTimeout(this.flushTimer)
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null
      if (this.closed) return
      void this.writeDisk()
    }, LAYOUT_DEBOUNCE_MS)
    if (typeof this.flushTimer.unref === 'function') {
      this.flushTimer.unref()
    }
  }

  private writeDisk(): Promise<void> {
    if (this.closed) return this.pendingFlush
    const content = this.serialize()
    this.pendingFlush = this.pendingFlush.catch(() => {}).then(() => flushFileToDisk(this.filePath, content))
    return this.pendingFlush
  }

  async flushNow(): Promise<void> {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer)
      this.flushTimer = null
    }
    if (this.closed) return
    await this.writeDisk()
  }

  close(): void {
    this.closed = true
    if (this.flushTimer) {
      clearTimeout(this.flushTimer)
      this.flushTimer = null
    }
  }
}
