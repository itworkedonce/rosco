import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import type { AiUndoEntrySummary, AiUndoState } from '../../../shared/types.ts'

export interface AiUndoSnapshot {
  id: string
  intent: string
  timestamp: number
  /** Previous content per resolved file path; `null` indicates the file did not exist before the edit. */
  files: Map<string, string | null>
}

export const DEFAULT_AI_UNDO_CAPACITY = 20

/** Capped in-memory ring buffer storing intent-labeled pre-edit file snapshots for instant atomic rollback. */
export class AiUndoRingBuffer {
  private readonly maxEntries: number
  private entries: AiUndoSnapshot[] = []
  private seq = 0

  constructor(maxEntries = DEFAULT_AI_UNDO_CAPACITY) {
    this.maxEntries = Math.max(1, maxEntries)
  }

  push(intent: string, files: Map<string, string | null>): AiUndoSnapshot {
    this.seq += 1
    const cleanIntent = intent.trim() || 'AI design update'
    const normalizedFiles = new Map<string, string | null>()
    for (const [filePath, before] of files) {
      normalizedFiles.set(path.resolve(filePath), before)
    }
    const snapshot: AiUndoSnapshot = {
      id: `ai-${Date.now()}-${this.seq}`,
      intent: cleanIntent,
      timestamp: Date.now(),
      files: normalizedFiles,
    }
    this.entries.push(snapshot)
    while (this.entries.length > this.maxEntries) {
      this.entries.shift()
    }
    return snapshot
  }

  captureBeforePaths(
    intent: string,
    absPaths: readonly string[],
    readKnown?: (resolvedPath: string) => string | undefined,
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
    return this.push(intent, files)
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
  }

  getState(): AiUndoState {
    const summaries = [...this.entries].reverse().map(toSummary)
    return {
      count: summaries.length,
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
