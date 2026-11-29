import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import type { RecentWorkspaceEntry } from '../shared/types.ts'

const MAX_RECENT_WORKSPACES = 20

export interface WorkspaceRegistryData {
  version: 1
  recent: RecentWorkspaceEntry[]
}

/** Resolve the registry file path, defaulting to `~/.semantic-canvas/workspaces.json`. */
export function resolveRegistryPath(overridePath?: string): string {
  const clean = overridePath?.trim()
  if (clean) return path.resolve(clean)
  return path.join(homedir(), '.semantic-canvas', 'workspaces.json')
}

function normalizeEntries(entries: unknown): RecentWorkspaceEntry[] {
  if (!Array.isArray(entries)) return []
  const byPath = new Map<string, RecentWorkspaceEntry>()
  for (const item of entries) {
    if (typeof item !== 'object' || item === null) continue
    const rec = item as Record<string, unknown>
    if (typeof rec.path !== 'string' || !rec.path.trim()) continue
    const resolved = path.resolve(rec.path)
    const name = typeof rec.name === 'string' && rec.name.trim() ? rec.name.trim() : path.basename(resolved) || resolved
    const lastOpenedAt =
      typeof rec.lastOpenedAt === 'number' && Number.isFinite(rec.lastOpenedAt) ? rec.lastOpenedAt : 0
    const prev = byPath.get(resolved)
    if (!prev || lastOpenedAt >= prev.lastOpenedAt) {
      byPath.set(resolved, { path: resolved, name, lastOpenedAt })
    }
  }
  return [...byPath.values()].sort((a, b) => b.lastOpenedAt - a.lastOpenedAt).slice(0, MAX_RECENT_WORKSPACES)
}

/** Read the persisted recent-workspaces registry without throwing on missing or invalid files. */
export function readWorkspaceRegistry(overridePath?: string): WorkspaceRegistryData {
  const filePath = resolveRegistryPath(overridePath)
  if (!existsSync(filePath)) {
    return { version: 1, recent: [] }
  }
  try {
    const raw = JSON.parse(readFileSync(filePath, 'utf8')) as unknown
    if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) {
      const rec = raw as Record<string, unknown>
      return {
        version: 1,
        recent: normalizeEntries(rec.recent),
      }
    }
  } catch {
    /* ignore malformed registry json */
  }
  return { version: 1, recent: [] }
}

function writeWorkspaceRegistry(filePath: string, data: WorkspaceRegistryData): void {
  mkdirSync(path.dirname(filePath), { recursive: true })
  writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
}

/** Record an opened workspace path at the top of the recent-workspaces list. */
export function recordRecentWorkspace(workspaceRoot: string, overridePath?: string): WorkspaceRegistryData {
  const filePath = resolveRegistryPath(overridePath)
  const resolved = path.resolve(workspaceRoot)
  const current = readWorkspaceRegistry(filePath)
  const nextEntry: RecentWorkspaceEntry = {
    path: resolved,
    name: path.basename(resolved) || resolved,
    lastOpenedAt: Date.now(),
  }
  const merged = normalizeEntries([nextEntry, ...current.recent.filter((e) => e.path !== resolved)])
  const nextData: WorkspaceRegistryData = { version: 1, recent: merged }
  try {
    writeWorkspaceRegistry(filePath, nextData)
  } catch {
    /* keep running if home directory is read-only */
  }
  return nextData
}

/** Remove an entry from the recent-workspaces list. */
export function removeRecentWorkspace(workspaceRoot: string, overridePath?: string): WorkspaceRegistryData {
  const filePath = resolveRegistryPath(overridePath)
  const resolved = path.resolve(workspaceRoot)
  const current = readWorkspaceRegistry(filePath)
  const nextData: WorkspaceRegistryData = {
    version: 1,
    recent: current.recent.filter((e) => e.path !== resolved),
  }
  try {
    writeWorkspaceRegistry(filePath, nextData)
  } catch {
    /* ignore write failures */
  }
  return nextData
}
