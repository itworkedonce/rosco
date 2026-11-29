import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fastContentHash, flushFileToDisk } from './fastIo.ts'

export const DEFAULT_UI_DEBOUNCE_MS = 120

export interface DebouncedWriteRequest {
  key: string
  absPath: string
  content: string
  baseHash?: string | null
  target: 'frame' | 'tokens'
  id: string
  flush?: boolean
}

export interface DebouncedWriteResult {
  ok: boolean
  debounced: boolean
  queued?: boolean
  conflict?: boolean
  reason?: string
  diskHash?: string
  expectedHash?: string | null
}

export interface WriteConflictDetail {
  target: 'frame' | 'tokens'
  id: string
  absPath: string
  reason: string
  diskHash: string
  expectedHash: string | null
}

interface PendingEntry {
  key: string
  absPath: string
  content: string
  baseHash: string | null
  target: 'frame' | 'tokens'
  id: string
  timer: ReturnType<typeof setTimeout>
  waiters: Array<(result: DebouncedWriteResult) => void>
}

export interface DebouncedHashGuardedWriterOptions {
  debounceMs?: number
  recordSelfWrite?: (absPath: string, content: string) => void
  onConflict?: (detail: WriteConflictDetail) => void
}

function readDiskHash(absPath: string): { exists: boolean; hash: string | null } {
  if (!existsSync(absPath)) {
    return { exists: false, hash: null }
  }
  const diskContent = readFileSync(absPath, 'utf8')
  return { exists: true, hash: fastContentHash(diskContent) }
}

/**
 * Debounces 60fps UI slider/picker writes (default 120ms) and verifies the on-disk hash
 * matches `baseHash` right before flushing so concurrent external edits are never clobbered.
 */
export class DebouncedHashGuardedWriter {
  readonly debounceMs: number
  private readonly recordSelfWrite?: (absPath: string, content: string) => void
  private readonly onConflict?: (detail: WriteConflictDetail) => void
  private pending = new Map<string, PendingEntry>()
  private closed = false

  constructor(options: DebouncedHashGuardedWriterOptions = {}) {
    const requested = options.debounceMs ?? DEFAULT_UI_DEBOUNCE_MS
    this.debounceMs = Math.min(150, Math.max(100, Math.round(requested)))
    this.recordSelfWrite = options.recordSelfWrite
    this.onConflict = options.onConflict
  }

  schedule(req: DebouncedWriteRequest): Promise<DebouncedWriteResult> {
    if (this.closed) {
      return Promise.resolve({
        ok: false,
        debounced: false,
        reason: 'Debounced writer is closed.',
      })
    }

    const resolvedPath = path.resolve(req.absPath)
    const existing = this.pending.get(req.key)

    let baseHash: string | null
    if (req.baseHash !== undefined) {
      baseHash = req.baseHash
    } else if (existing) {
      baseHash = existing.baseHash
    } else {
      baseHash = readDiskHash(resolvedPath).hash
    }

    if (existing) {
      clearTimeout(existing.timer)
    }

    const waiters = existing ? existing.waiters : []

    return new Promise<DebouncedWriteResult>((resolve) => {
      if (req.flush) {
        waiters.push(resolve)
      }

      const entry: PendingEntry = {
        key: req.key,
        absPath: resolvedPath,
        content: req.content,
        baseHash,
        target: req.target,
        id: req.id,
        waiters,
        timer: setTimeout(() => {
          void this.commitEntry(req.key)
        }, this.debounceMs),
      }
      if (typeof entry.timer.unref === 'function') {
        entry.timer.unref()
      }

      this.pending.set(req.key, entry)

      if (!req.flush) {
        resolve({
          ok: true,
          debounced: false,
          queued: true,
          expectedHash: baseHash,
        })
      }
    })
  }

  private async commitEntry(key: string): Promise<void> {
    const entry = this.pending.get(key)
    if (!entry) return
    this.pending.delete(key)

    if (this.closed) {
      const closedResult: DebouncedWriteResult = {
        ok: false,
        debounced: true,
        reason: 'Debounced writer closed before flush.',
      }
      for (const resolve of entry.waiters) resolve(closedResult)
      return
    }

    const disk = readDiskHash(entry.absPath)
    const matched = entry.baseHash === null ? !disk.exists : disk.exists && disk.hash === entry.baseHash

    if (!matched) {
      const diskHash = disk.hash ?? 'missing'
      const reason = `Write conflict on ${path.basename(entry.absPath)}: file was modified externally (expected hash ${String(entry.baseHash)}, found ${diskHash}).`
      this.onConflict?.({
        target: entry.target,
        id: entry.id,
        absPath: entry.absPath,
        reason,
        diskHash,
        expectedHash: entry.baseHash,
      })
      const conflictResult: DebouncedWriteResult = {
        ok: false,
        debounced: true,
        conflict: true,
        reason,
        diskHash,
        expectedHash: entry.baseHash,
      }
      for (const resolve of entry.waiters) resolve(conflictResult)
      return
    }

    this.recordSelfWrite?.(entry.absPath, entry.content)
    await flushFileToDisk(entry.absPath, entry.content)

    const nextHash = fastContentHash(entry.content)
    const okResult: DebouncedWriteResult = {
      ok: true,
      debounced: true,
      diskHash: nextHash,
      expectedHash: entry.baseHash,
    }
    for (const resolve of entry.waiters) resolve(okResult)
  }

  hasPending(key?: string): boolean {
    if (key !== undefined) return this.pending.has(key)
    return this.pending.size > 0
  }

  close(): void {
    this.closed = true
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer)
      const aborted: DebouncedWriteResult = {
        ok: false,
        debounced: false,
        reason: 'Debounced writer closed.',
      }
      for (const resolve of entry.waiters) resolve(aborted)
    }
    this.pending.clear()
  }
}
