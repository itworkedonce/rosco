import type { StackWrite } from '../../shared/frameStack'
import { applyPageChanges, canvasPages, samePages } from '../../shared/pages'
import type { ClientCanvas, CanvasGuide, CanvasPageInfo, Frame } from '../../shared/types'
import { api } from './api'
import { requestFrame } from './frameBridge'
import { clearElementId, elementIdAt, elementName, setElementName } from './layers'
import { frameHtmlReady } from './pages'
import { useStore } from './store'
import { loadFramePages } from './ws'

/** Server-backed undo bridge (`api.undoAiEdit()`) + tiny capped metadata undo stack. */
const MAX_META_HISTORY = 20

type MetaEntry =
  | {
      type: 'pages'
      canvasId: string
      before: CanvasPageInfo[]
      after: CanvasPageInfo[]
      activeBefore: string | null
      activeAfter: string | null
      aiCount: number
    }
  | { type: 'guide'; canvasId: string; before: CanvasGuide | null; after: CanvasGuide | null; aiCount: number }
  | {
      type: 'page-background'
      canvasId: string
      pageId: string
      before: string | null
      after: string | null
      aiCount: number
    }
  | { type: 'stack'; canvasId: string; before: StackWrite[]; after: StackWrite[]; aiCount: number }

export interface HistoryEntry {
  readonly id: number
}

const undoStack: MetaEntry[] = []
const redoStack: MetaEntry[] = []
let busy = false
let epoch = 0
let entrySeq = 0
let inflight: Promise<void> = Promise.resolve()

function pushMeta(entry: MetaEntry) {
  if (undoStack.length >= MAX_META_HISTORY) undoStack.shift()
  undoStack.push(entry)
  redoStack.length = 0
}

export function trackSave(p: Promise<unknown>) {
  const prev = inflight
  inflight = prev.then(() =>
    p.then(
      () => undefined,
      () => undefined,
    ),
  )
}

export function historyEpoch() {
  return epoch
}

export function clearHistory() {
  epoch += 1
  undoStack.length = 0
  redoStack.length = 0
}

export function guidesLeaving(canvas: ClientCanvas, next: CanvasPageInfo[]): CanvasGuide[] {
  return (canvas.guides ?? []).filter((g) => !next.some((page) => page.id === g.pageId)).map((g) => ({ ...g }))
}

export async function saveLayerName(frameId: string, selector: string, name: string | null, stamp?: string) {
  const store = useStore.getState()
  const frame = store.canvas?.frames.find((f) => f.id === frameId)
  if (!frame) throw new Error('Frame removed')
  const before = elementName(frame.html, selector)
  const stamping = !!stamp && elementIdAt(frame.html, selector) === null
  const html = setElementName(frame.html, selector, name, stamp)
  if (html === null) throw new Error('Layer removed')
  const started = epoch
  store.patchFrameLocal(frameId, { html })
  const mirrored = requestFrame(frameId, 'rosco:rename', { selector, name, ...(stamping ? { elementId: stamp } : {}) })
  try {
    await api.updateFrame(frameId, { html })
    await mirrored
  } catch (err) {
    const s = useStore.getState()
    const current = s.canvas?.frames.find((f) => f.id === frameId)
    if (
      s.canvas?.id === frame.canvasId &&
      epoch === started &&
      current &&
      elementName(current.html, selector) === name
    ) {
      const named = setElementName(current.html, selector, before)
      const rollback = named !== null && stamping ? clearElementId(named, selector) : named
      if (rollback !== null) {
        s.patchFrameLocal(frameId, { html: rollback })
        await requestFrame(frameId, 'rosco:rename', {
          selector,
          name: before,
          ...(stamping ? { elementId: null } : {}),
        })
      }
    }
    throw err
  }
}

export async function saveStack(canvasId: string, before: StackWrite[], after: StackWrite[]) {
  const applyLocal = (writes: StackWrite[]) => {
    const s = useStore.getState()
    if (s.canvas?.id !== canvasId) return
    for (const { id, z } of writes) s.patchFrameLocal(id, { z })
  }
  applyLocal(after)
  try {
    await api.restackFrames(canvasId, after)
  } catch (err) {
    applyLocal(before)
    throw err
  }
}

export function recordStack(canvasId: string, before: StackWrite[], after: StackWrite[]) {
  if (after.length) pushMeta({ type: 'stack', canvasId, before, after, aiCount: useStore.getState().aiUndo.count })
}

export function recordPages(
  canvasId: string,
  before: CanvasPageInfo[],
  after: CanvasPageInfo[],
  activeBefore: string | null,
  activeAfter: string | null,
  _guides: CanvasGuide[] = [],
) {
  if (!samePages(before, after))
    pushMeta({
      type: 'pages',
      canvasId,
      before: before.map((p) => ({ ...p })),
      after: after.map((p) => ({ ...p })),
      activeBefore,
      activeAfter,
      aiCount: useStore.getState().aiUndo.count,
    })
}

export function recordGuide(canvasId: string, before: CanvasGuide | null, after: CanvasGuide | null) {
  if (before || after) pushMeta({ type: 'guide', canvasId, before, after, aiCount: useStore.getState().aiUndo.count })
}

export function recordPageBackground(canvasId: string, pageId: string, before: string | null, after: string | null) {
  if (before !== after)
    pushMeta({ type: 'page-background', canvasId, pageId, before, after, aiCount: useStore.getState().aiUndo.count })
}

export function deleteFrameTracked(frame: Frame) {
  deleteFramesTracked([frame])
}

export function deleteFramesTracked(frames: Frame[]) {
  if (!frames.every((frame) => frameHtmlReady(useStore.getState(), frame.id))) {
    const ids = new Set(frames.map((frame) => frame.id))
    loadFramePages([...ids])
      .then(() => {
        const current = (useStore.getState().canvas?.frames ?? []).filter((frame) => ids.has(frame.id))
        if (current.length) deleteFramesTracked(current)
      })
      .catch(console.error)
    return
  }
  for (const f of frames) api.deleteFrame(f.id, f.updatedAt).catch(console.error)
}

export function replaceFramesTracked(replacements: { target: Frame; created: Frame[] }[], _leftovers: Frame[] = []) {
  for (const { target } of replacements) api.deleteFrame(target.id, target.updatedAt).catch(console.error)
}

/* Lean no-op shims for callers whose frame HTML edits are tracked by the server. */
const noopEntry = (): HistoryEntry => ({ id: ++entrySeq })
export function recordUpdate(..._args: unknown[]): HistoryEntry {
  return noopEntry()
}
export function recordUpdates(_items: { frameId: string; before: Partial<Frame>; after: Partial<Frame> }[]) {}
export function recordLayerName(..._args: unknown[]): HistoryEntry {
  return noopEntry()
}
export function recordCreate(..._args: unknown[]): HistoryEntry {
  return noopEntry()
}
export function recordCreates(..._args: unknown[]) {}
export function dropEntry(_entry: HistoryEntry) {}
export function keepTransferDestination(_entry: HistoryEntry) {}
export function recordDrawingTransfer(..._args: unknown[]): HistoryEntry {
  return noopEntry()
}
export function recordLayersTransfer(..._args: unknown[]): HistoryEntry {
  return noopEntry()
}
export function dropTransferSource(..._args: unknown[]) {}
export function recordShellRewrite(..._args: unknown[]): HistoryEntry {
  return noopEntry()
}
export function noteSaved(..._args: unknown[]) {}
export function recordFrameAround(..._args: unknown[]): HistoryEntry {
  return noopEntry()
}
export function keepShell(..._args: unknown[]) {}
export function recordPageCopy(..._args: unknown[]) {}

async function applyMeta(entry: MetaEntry, direction: 'undo' | 'redo'): Promise<boolean> {
  const s = useStore.getState()
  const canvas = s.canvas
  if (!canvas || canvas.id !== entry.canvasId) return false
  const forward = direction === 'redo'
  if (entry.type === 'pages') {
    const expected = canvasPages(canvas)
    const saved = await api.setPages(
      canvas.id,
      applyPageChanges(expected, forward ? entry.before : entry.after, forward ? entry.after : entry.before),
      expected,
    )
    s.setPages(saved, canvas.id)
    const active = forward ? entry.activeAfter : entry.activeBefore
    if (active) s.setActivePage(active)
    return true
  }
  if (entry.type === 'guide') {
    const target = forward ? entry.after : entry.before
    const id = (entry.after ?? entry.before)?.id
    if (!id || (target && !canvasPages(canvas).some((page) => page.id === target.pageId))) return false
    s.setGuideLocal(id, target)
    if (target) await api.putGuide(canvas.id, target)
    else await api.deleteGuide(canvas.id, id)
    return true
  }
  if (entry.type === 'page-background') {
    const target = forward ? entry.after : entry.before
    if (!canvasPages(canvas).some((page) => page.id === entry.pageId)) return false
    s.setPageBackgroundLocal(entry.pageId, target)
    await api.setPageBackground(canvas.id, entry.pageId, target)
    return true
  }
  const writes = forward ? entry.after : entry.before
  if (!writes.length) return false
  await saveStack(canvas.id, forward ? entry.before : entry.after, writes)
  return true
}

export async function undo() {
  if (busy) return
  busy = true
  try {
    await inflight
    const state = useStore.getState()
    const topMeta = undoStack[undoStack.length - 1]
    if (topMeta && (topMeta.aiCount === state.aiUndo.count || state.aiUndo.count === 0)) {
      const entry = undoStack.pop()!
      if (await applyMeta(entry, 'undo')) redoStack.push(entry)
      return
    }
    if (state.aiUndo.count > 0) {
      const result = await api.undoAiEdit()
      useStore.getState().setAiUndo(result.aiUndo)
      useStore.getState().bumpTokenTick()
      if (result.revertedIntent) useStore.getState().pushNotice(`Reverted: ${result.revertedIntent}`)
      return
    }
    const entry = undoStack.pop()
    if (entry && (await applyMeta(entry, 'undo'))) redoStack.push(entry)
  } catch (err) {
    console.error('undo failed', err)
  } finally {
    busy = false
  }
}

export async function redo() {
  if (busy) return
  busy = true
  try {
    await inflight
    const entry = redoStack.pop()
    if (entry && (await applyMeta(entry, 'redo'))) {
      undoStack.push(entry)
      return
    }
    if ((useStore.getState().aiUndo.redoCount ?? 0) > 0) {
      const result = await api.redoAiEdit()
      useStore.getState().setAiUndo(result.aiUndo)
      useStore.getState().bumpTokenTick()
      if (result.redoneIntent) useStore.getState().pushNotice(`Redone: ${result.redoneIntent}`)
    }
  } catch (err) {
    console.error('redo failed', err)
  } finally {
    busy = false
  }
}

export interface TurnBaseline {
  canvasId: string
  aiUndoCount: number
  epoch: number
  frames: Array<{ id: string; html: string }>
}

/** Capture a pre-turn baseline for stay-open floating prompt turns without touching `AiUndoRingBuffer`. */
export function captureTurnBaseline(canvasId: string): TurnBaseline {
  const s = useStore.getState()
  return {
    canvasId,
    aiUndoCount: s.aiUndo.count,
    epoch: historyEpoch(),
    frames: (s.canvas?.frames ?? []).map((f) => ({ id: f.id, html: f.html })),
  }
}

/** Roll back any intermediate AI edits from a discarded floating turn, keeping `AiUndoRingBuffer` clean. */
export async function discardFloatingTurn(baseline: TurnBaseline): Promise<number> {
  if (busy) return 0
  busy = true
  let reverted = 0
  try {
    await inflight
    while (historyEpoch() === baseline.epoch && useStore.getState().aiUndo.count > baseline.aiUndoCount) {
      const result = await api.undoAiEdit()
      useStore.getState().setAiUndo(result.aiUndo)
      useStore.getState().bumpTokenTick()
      reverted += 1
      if (!result.ok) break
    }
    return reverted
  } catch (err) {
    console.error('discardFloatingTurn failed', err)
    return reverted
  } finally {
    busy = false
  }
}

/** Step a stay-open floating turn forward or backward to a specific `AiUndoRingBuffer` count. */
export async function stepFloatingTurnTo(targetAiUndoCount: number, epoch: number): Promise<void> {
  if (busy) return
  busy = true
  try {
    await inflight
    while (historyEpoch() === epoch && useStore.getState().aiUndo.count > targetAiUndoCount) {
      const res = await api.undoAiEdit()
      useStore.getState().setAiUndo(res.aiUndo)
      useStore.getState().bumpTokenTick()
      if (!res.ok) break
    }
    while (historyEpoch() === epoch && useStore.getState().aiUndo.count < targetAiUndoCount) {
      const res = await api.redoAiEdit()
      useStore.getState().setAiUndo(res.aiUndo)
      useStore.getState().bumpTokenTick()
      if (!res.ok) break
    }
  } catch (err) {
    console.error('stepFloatingTurnTo failed', err)
  } finally {
    busy = false
  }
}

/** Commit a floating turn, collapsing multi-nudge single-frame HTML edits into one `AiUndoRingBuffer` checkpoint. */
export async function saveFloatingTurn(
  baseline: TurnBaseline,
  targetAiUndoCount?: number,
): Promise<{ savedEdits: number }> {
  if (busy) return { savedEdits: 0 }
  busy = true
  try {
    await inflight
    const s = useStore.getState()
    if (historyEpoch() !== baseline.epoch) return { savedEdits: 0 }
    if (typeof targetAiUndoCount === 'number') {
      while (historyEpoch() === baseline.epoch && useStore.getState().aiUndo.count > targetAiUndoCount) {
        const res = await api.undoAiEdit()
        useStore.getState().setAiUndo(res.aiUndo)
        if (!res.ok) break
      }
      while (historyEpoch() === baseline.epoch && useStore.getState().aiUndo.count < targetAiUndoCount) {
        const res = await api.redoAiEdit()
        useStore.getState().setAiUndo(res.aiUndo)
        if (!res.ok) break
      }
    }
    const delta = useStore.getState().aiUndo.count - baseline.aiUndoCount
    if (delta <= 0) return { savedEdits: 0 }
    if (delta === 1) {
      const aiUndo = await api.getAiUndo().catch(() => null)
      if (aiUndo) s.setAiUndo(aiUndo)
      return { savedEdits: 1 }
    }
    const currentFrames = s.canvas?.frames ?? []
    const sameSet =
      currentFrames.length === baseline.frames.length &&
      baseline.frames.every((bf) => currentFrames.some((cf) => cf.id === bf.id))
    const changedFrames = sameSet
      ? currentFrames.filter((cf) => {
          const bf = baseline.frames.find((b) => b.id === cf.id)
          return bf && bf.html !== cf.html
        })
      : []
    if (sameSet && changedFrames.length === 1) {
      const target = changedFrames[0]!
      const finalHtml = target.html
      while (historyEpoch() === baseline.epoch && useStore.getState().aiUndo.count > baseline.aiUndoCount) {
        const res = await api.undoAiEdit()
        useStore.getState().setAiUndo(res.aiUndo)
        if (!res.ok) break
      }
      await api.updateFrame(target.id, { html: finalHtml })
      useStore.getState().patchFrameLocal(target.id, { html: finalHtml })
      const aiUndo = await api.getAiUndo().catch(() => null)
      if (aiUndo) useStore.getState().setAiUndo(aiUndo)
      useStore.getState().bumpTokenTick()
      return { savedEdits: 1 }
    }
    const aiUndo = await api.getAiUndo().catch(() => null)
    if (aiUndo) useStore.getState().setAiUndo(aiUndo)
    return { savedEdits: delta }
  } catch (err) {
    console.error('saveFloatingTurn failed', err)
    return { savedEdits: 0 }
  } finally {
    busy = false
  }
}
