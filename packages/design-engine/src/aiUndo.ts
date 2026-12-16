import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import type { AiUndoEntrySummary, AiUndoState } from '../../../shared/types.ts'

export interface AiUndoSnapshot {
  id: string
  intent: string
  timestamp: number
  /** Optional key for coalescing rapid burst UI edits into a single pre-burst snapshot. */
  coalesceKey?: string
  /** Previous content per resolved file path; `null` indicates the file did not exist before the edit. */
  files: Map<string, string | null>
}

export interface AiUndoPushOptions {
  coalesceKey?: string
  coalesceWindowMs?: number
}

export const DEFAULT_AI_UNDO_CAPACITY = 20
export const DEFAULT_UNDO_COALESCE_WINDOW_MS = 800

/** Capped in-memory ring buffer storing intent-labeled pre-edit file snapshots for instant atomic rollback. */
export class AiUndoRingBuffer {
  private readonly maxEntries: number
  private entries: AiUndoSnapshot[] = []
  private redoEntries: AiUndoSnapshot[] = []
  private seq = 0
  private activeCoalesce: { key: string; windowMs: number } | null = null

  constructor(maxEntries = DEFAULT_AI_UNDO_CAPACITY) {
    this.maxEntries = Math.max(1, maxEntries)
  }

  /** Scope a turn-level coalesce key so multi-step agent edits collapse into one atomic undo snapshot. */
  setActiveCoalesce(key: string | null, windowMs = 120_000): void {
    const clean = key?.trim()
    this.activeCoalesce = clean ? { key: clean, windowMs: Math.max(1000, windowMs) } : null
  }

  private normalizeFiles(files: Map<string, string | null>): Map<string, string | null> {
    const normalized = new Map<string, string | null>()
    for (const [filePath, before] of files) {
      normalized.set(path.resolve(filePath), before)
    }
    return normalized
  }

  private buildSnapshot(intent: string, files: Map<string, string | null>, coalesceKey?: string): AiUndoSnapshot {
    this.seq += 1
    return {
      id: `ai-${Date.now()}-${this.seq}`,
      intent: intent.trim() || 'AI design update',
      timestamp: Date.now(),
      ...(coalesceKey ? { coalesceKey } : {}),
      files: this.normalizeFiles(files),
    }
  }

  push(intent: string, files: Map<string, string | null>, options?: AiUndoPushOptions): AiUndoSnapshot {
    const now = Date.now()
    const cleanIntent = intent.trim() || 'AI design update'
    const normalizedFiles = this.normalizeFiles(files)
    this.redoEntries = []

    const coalesceKey = this.activeCoalesce?.key ?? (options?.coalesceKey?.trim() || undefined)
    const coalesceWindowMs =
      this.activeCoalesce?.windowMs ?? options?.coalesceWindowMs ?? DEFAULT_UNDO_COALESCE_WINDOW_MS
    const latest = this.entries[this.entries.length - 1]
    if (coalesceKey && latest && latest.coalesceKey === coalesceKey && now - latest.timestamp <= coalesceWindowMs) {
      for (const [resolvedPath, before] of normalizedFiles) {
        // Keep the original pre-burst snapshot for any file already captured in this burst.
        if (!latest.files.has(resolvedPath)) {
          latest.files.set(resolvedPath, before)
        }
      }
      latest.intent = cleanIntent
      latest.timestamp = now
      return latest
    }

    const snapshot = this.buildSnapshot(cleanIntent, normalizedFiles, coalesceKey)
    this.entries.push(snapshot)
    while (this.entries.length > this.maxEntries) {
      this.entries.shift()
    }
    return snapshot
  }

  pushUndoPreservingRedo(intent: string, files: Map<string, string | null>): AiUndoSnapshot {
    const snapshot = this.buildSnapshot(intent, files)
    this.entries.push(snapshot)
    while (this.entries.length > this.maxEntries) {
      this.entries.shift()
    }
    return snapshot
  }

  pushRedo(intent: string, files: Map<string, string | null>): AiUndoSnapshot {
    const snapshot = this.buildSnapshot(intent, files)
    this.redoEntries.push(snapshot)
    while (this.redoEntries.length > this.maxEntries) {
      this.redoEntries.shift()
    }
    return snapshot
  }

  popRedo(): AiUndoSnapshot | null {
    return this.redoEntries.pop() ?? null
  }

  captureBeforePaths(
    intent: string,
    absPaths: readonly string[],
    readKnown?: (resolvedPath: string) => string | undefined,
    options?: AiUndoPushOptions,
  ): AiUndoSnapshot {
    const files = new Map<string, string | null>()
    for (const rawPath of absPaths) {
      const resolved = path.resolve(rawPath)
      if (files.has(resolved)) continue
      const known = readKnown?.(resolved)
      if (known !== undefined) {
        files.set(resolved, known)
      } else {
        files.set(resolved, existsSync(resolved) ? readFileSync(resolved, 'utf8') : null)
      }
    }
    return this.push(intent, files, options)
  }

  peek(): AiUndoEntrySummary | null {
    const latest = this.entries[this.entries.length - 1]
    return latest ? toSummary(latest) : null
  }

  pop(): AiUndoSnapshot | null {
    return this.entries.pop() ?? null
  }

  size(): number {
    return this.entries.length
  }

  clear(): void {
    this.entries = []
    this.redoEntries = []
  }

  getState(): AiUndoState {
    const summaries = [...this.entries].reverse().map(toSummary)
    return {
      count: summaries.length,
      redoCount: this.redoEntries.length,
      latest: summaries[0] ?? null,
      entries: summaries,
    }
  }
}

function toSummary(snapshot: AiUndoSnapshot): AiUndoEntrySummary {
  return {
    id: snapshot.id,
    intent: snapshot.intent,
    timestamp: snapshot.timestamp,
    fileCount: snapshot.files.size,
    files: [...snapshot.files.keys()],
  }
}
