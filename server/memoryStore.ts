import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { nanoid } from 'nanoid'
import { flushFileToDisk } from '../packages/design-engine/src/index.ts'
import type { DesignDecision, GuidelineDoc, MemoryProposal, MemoryReference } from '../shared/types.ts'

export interface GuidelineHistoryEntry {
  markdown: string
  savedAt: number
  savedBy: string
}

export interface WorkspaceMemoryState {
  guidelines: GuidelineDoc[]
  guidelineHistory: Record<string, GuidelineHistoryEntry[]>
  references: MemoryReference[]
  decisions: DesignDecision[]
  proposals: MemoryProposal[]
}

const DEFAULT_GUIDELINE_NAME = 'design-rules'
const DEFAULT_GUIDELINE_TITLE = 'Design Rules'
const DEFAULT_ACTOR = 'Local Designer'

export function memoryFilePath(workspaceRoot: string): string {
  return path.join(path.resolve(workspaceRoot), '.canvas', 'memory.json')
}

function readDesignMdSeed(workspaceRoot: string): GuidelineDoc | null {
  const designMdPath = path.join(path.resolve(workspaceRoot), 'design-system', 'DESIGN.md')
  if (!existsSync(designMdPath)) return null
  try {
    const markdown = readFileSync(designMdPath, 'utf8').trim()
    if (!markdown) return null
    return {
      name: DEFAULT_GUIDELINE_NAME,
      title: DEFAULT_GUIDELINE_TITLE,
      markdown,
      updatedAt: Date.now(),
      updatedBy: 'DESIGN.md',
    }
  } catch {
    return null
  }
}

export function readMemoryState(workspaceRoot: string): WorkspaceMemoryState {
  const memPath = memoryFilePath(workspaceRoot)
  if (!existsSync(memPath)) {
    const seeded = readDesignMdSeed(workspaceRoot)
    return {
      guidelines: seeded ? [seeded] : [],
      guidelineHistory: seeded
        ? {
            [seeded.name]: [{ markdown: seeded.markdown, savedAt: seeded.updatedAt, savedBy: seeded.updatedBy }],
          }
        : {},
      references: [],
      decisions: [],
      proposals: [],
    }
  }

  try {
    const raw = JSON.parse(readFileSync(memPath, 'utf8')) as unknown
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      return { guidelines: [], guidelineHistory: {}, references: [], decisions: [], proposals: [] }
    }
    const rec = raw as Partial<WorkspaceMemoryState>
    return {
      guidelines: Array.isArray(rec.guidelines) ? rec.guidelines : [],
      guidelineHistory:
        rec.guidelineHistory && typeof rec.guidelineHistory === 'object' && !Array.isArray(rec.guidelineHistory)
          ? rec.guidelineHistory
          : {},
      references: Array.isArray(rec.references) ? rec.references : [],
      decisions: Array.isArray(rec.decisions) ? rec.decisions : [],
      proposals: Array.isArray(rec.proposals) ? rec.proposals : [],
    }
  } catch {
    return { guidelines: [], guidelineHistory: {}, references: [], decisions: [], proposals: [] }
  }
}

async function writeMemoryState(workspaceRoot: string, state: WorkspaceMemoryState): Promise<void> {
  await flushFileToDisk(memoryFilePath(workspaceRoot), JSON.stringify(state, null, 2) + '\n')
}

export function slugifyGuidelineName(rawName: string): string {
  const slug = rawName
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
  return slug || 'guideline'
}

export async function upsertOrDeleteGuideline(
  workspaceRoot: string,
  rawName: string,
  input: { markdown: string; title?: string; updatedBy?: string },
): Promise<{ name: string; doc: GuidelineDoc | null; state: WorkspaceMemoryState }> {
  const state = readMemoryState(workspaceRoot)
  const name = slugifyGuidelineName(rawName)
  const now = Date.now()
  const updatedBy = input.updatedBy?.trim() || DEFAULT_ACTOR
  const trimmed = input.markdown.trim()

  const prevHistory = state.guidelineHistory[name] ?? []
  let doc: GuidelineDoc | null = null

  if (!trimmed) {
    state.guidelines = state.guidelines.filter((g) => g.name !== name)
    state.guidelineHistory[name] = [{ markdown: '', savedAt: now, savedBy: updatedBy }, ...prevHistory].slice(0, 50)
  } else {
    const existing = state.guidelines.find((g) => g.name === name)
    doc = {
      name,
      ...(input.title?.trim() ? { title: input.title.trim() } : existing?.title ? { title: existing.title } : {}),
      markdown: input.markdown,
      updatedAt: now,
      updatedBy,
      ...(existing?.x !== undefined ? { x: existing.x } : {}),
      ...(existing?.y !== undefined ? { y: existing.y } : {}),
    }
    state.guidelines = [...state.guidelines.filter((g) => g.name !== name), doc].sort((a, b) =>
      a.name.localeCompare(b.name),
    )
    state.guidelineHistory[name] = [
      { markdown: input.markdown, savedAt: now, savedBy: updatedBy },
      ...prevHistory,
    ].slice(0, 50)
  }

  await writeMemoryState(workspaceRoot, state)
  return { name, doc, state }
}

export function getGuidelineHistory(workspaceRoot: string, rawName: string): GuidelineHistoryEntry[] {
  const state = readMemoryState(workspaceRoot)
  const name = slugifyGuidelineName(rawName)
  return state.guidelineHistory[name] ?? []
}

export async function pinMemoryReference(
  workspaceRoot: string,
  input: {
    frameId: string
    title: string
    html: string
    width: number
    height: number
    pinnedBy?: string
  },
): Promise<{ reference: MemoryReference; state: WorkspaceMemoryState }> {
  const state = readMemoryState(workspaceRoot)
  const reference: MemoryReference = {
    id: `ref-${nanoid(10)}`,
    frameId: input.frameId,
    title: input.title,
    html: input.html,
    width: input.width,
    height: input.height,
    pinnedBy: input.pinnedBy?.trim() || DEFAULT_ACTOR,
    pinnedAt: Date.now(),
  }
  state.references = [reference, ...state.references.filter((r) => r.frameId !== input.frameId)].slice(0, 50)
  await writeMemoryState(workspaceRoot, state)
  return { reference, state }
}

export async function unpinMemoryReference(
  workspaceRoot: string,
  refId: string,
): Promise<{ removed: boolean; state: WorkspaceMemoryState }> {
  const state = readMemoryState(workspaceRoot)
  const before = state.references.length
  state.references = state.references.filter((r) => r.id !== refId)
  const removed = state.references.length !== before
  if (removed) {
    await writeMemoryState(workspaceRoot, state)
  }
  return { removed, state }
}

export async function addMemoryDecision(
  workspaceRoot: string,
  input: {
    text: string
    summary?: string
    source?: 'feedback' | 'comment' | 'chat'
    frameId?: string
    from?: string
    agentName?: string
  },
): Promise<{ decision: DesignDecision; state: WorkspaceMemoryState }> {
  const state = readMemoryState(workspaceRoot)
  const decision: DesignDecision = {
    id: `dec-${nanoid(10)}`,
    text: input.text.trim(),
    ...(input.summary?.trim() ? { summary: input.summary.trim() } : {}),
    source: input.source ?? 'chat',
    ...(input.frameId ? { frameId: input.frameId } : {}),
    from: input.from?.trim() || DEFAULT_ACTOR,
    ...(input.agentName?.trim() ? { agentName: input.agentName.trim() } : {}),
    at: Date.now(),
  }
  state.decisions = [decision, ...state.decisions].slice(0, 100)
  await writeMemoryState(workspaceRoot, state)
  return { decision, state }
}

export async function addMemoryProposal(
  workspaceRoot: string,
  input: {
    guideName: string
    guideTitle?: string
    rule: string
    rationale: string
    basedOn?: string[]
  },
): Promise<{ proposal: MemoryProposal; state: WorkspaceMemoryState }> {
  const state = readMemoryState(workspaceRoot)
  const proposal: MemoryProposal = {
    id: `prop-${nanoid(10)}`,
    guideName: slugifyGuidelineName(input.guideName),
    ...(input.guideTitle?.trim() ? { guideTitle: input.guideTitle.trim() } : {}),
    rule: input.rule.trim(),
    rationale: input.rationale.trim(),
    basedOn: input.basedOn ?? [],
    at: Date.now(),
    status: 'pending',
  }
  state.proposals = [proposal, ...state.proposals].slice(0, 100)
  await writeMemoryState(workspaceRoot, state)
  return { proposal, state }
}

export async function resolveMemoryProposal(
  workspaceRoot: string,
  proposalId: string,
  accept: boolean,
  resolvedBy = DEFAULT_ACTOR,
): Promise<{
  proposal: MemoryProposal
  updatedGuideline: { name: string; doc: GuidelineDoc } | null
  state: WorkspaceMemoryState
} | null> {
  const state = readMemoryState(workspaceRoot)
  const idx = state.proposals.findIndex((p) => p.id === proposalId)
  if (idx === -1) return null

  const existing = state.proposals[idx]!
  const now = Date.now()
  const resolved: MemoryProposal = {
    ...existing,
    status: accept ? 'accepted' : 'dismissed',
    resolvedBy,
    resolvedAt: now,
  }
  state.proposals[idx] = resolved

  let updatedGuideline: { name: string; doc: GuidelineDoc } | null = null
  if (accept) {
    const guideSlug = slugifyGuidelineName(existing.guideName)
    const curGuide = state.guidelines.find((g) => g.name === guideSlug)
    const ruleLine = existing.rule.trim().startsWith('-') ? existing.rule.trim() : `- ${existing.rule.trim()}`
    const nextMarkdown = curGuide?.markdown.trim()
      ? `${curGuide.markdown.trimEnd()}\n${ruleLine}\n`
      : `# ${existing.guideTitle ?? guideSlug}\n\n${ruleLine}\n`

    const nextDoc: GuidelineDoc = {
      name: guideSlug,
      ...(existing.guideTitle ? { title: existing.guideTitle } : curGuide?.title ? { title: curGuide.title } : {}),
      markdown: nextMarkdown,
      updatedAt: now,
      updatedBy: resolvedBy,
      ...(curGuide?.x !== undefined ? { x: curGuide.x } : {}),
      ...(curGuide?.y !== undefined ? { y: curGuide.y } : {}),
    }
    state.guidelines = [...state.guidelines.filter((g) => g.name !== guideSlug), nextDoc].sort((a, b) =>
      a.name.localeCompare(b.name),
    )
    const prevHistory = state.guidelineHistory[guideSlug] ?? []
    state.guidelineHistory[guideSlug] = [
      { markdown: nextMarkdown, savedAt: now, savedBy: resolvedBy },
      ...prevHistory,
    ].slice(0, 50)
    updatedGuideline = { name: guideSlug, doc: nextDoc }
  }

  await writeMemoryState(workspaceRoot, state)
  return { proposal: resolved, updatedGuideline, state }
}
