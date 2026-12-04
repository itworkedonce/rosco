import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { nanoid } from 'nanoid'
import { flushFileToDisk } from '../packages/design-engine/src/index.ts'
import type { CommentAnchorInput } from '../shared/comments.ts'
import type { ElementComment } from '../shared/types.ts'

const DEFAULT_ACTOR = 'Local Designer'

export function commentsFilePath(workspaceRoot: string): string {
  return path.join(path.resolve(workspaceRoot), '.canvas', 'comments.json')
}

export function readWorkspaceComments(workspaceRoot: string): ElementComment[] {
  const filePath = commentsFilePath(workspaceRoot)
  if (!existsSync(filePath)) return []
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as unknown
    if (Array.isArray(parsed)) return parsed as ElementComment[]
    if (typeof parsed === 'object' && parsed !== null && Array.isArray((parsed as { comments?: unknown }).comments)) {
      return (parsed as { comments: ElementComment[] }).comments
    }
    return []
  } catch {
    return []
  }
}

async function writeWorkspaceComments(workspaceRoot: string, comments: ElementComment[]): Promise<void> {
  await flushFileToDisk(commentsFilePath(workspaceRoot), JSON.stringify({ comments }, null, 2) + '\n')
}

export async function createWorkspaceComment(
  workspaceRoot: string,
  input: {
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
  },
): Promise<ElementComment> {
  const comments = readWorkspaceComments(workspaceRoot)
  const comment: ElementComment = {
    id: `cmt-${nanoid(10)}`,
    canvasId: input.canvasId,
    ...(input.frameId ? { frameId: input.frameId } : {}),
    ...(input.pageId ? { pageId: input.pageId } : {}),
    ...(input.elementId ? { elementId: input.elementId } : {}),
    snippet: input.snippet ?? '',
    ...(typeof input.x === 'number' && Number.isFinite(input.x) ? { x: input.x } : {}),
    ...(typeof input.y === 'number' && Number.isFinite(input.y) ? { y: input.y } : {}),
    ...(input.elementOrigin ? { elementOrigin: input.elementOrigin } : {}),
    from: input.from?.trim() || DEFAULT_ACTOR,
    text: input.text.trim(),
    at: Date.now(),
  }
  const next = [comment, ...comments].slice(0, 500)
  await writeWorkspaceComments(workspaceRoot, next)
  return comment
}

export async function replyWorkspaceComment(
  workspaceRoot: string,
  commentId: string,
  input: { text: string; from?: string },
): Promise<ElementComment | null> {
  const comments = readWorkspaceComments(workspaceRoot)
  const target = comments.find((c) => c.id === commentId)
  if (!target) return null
  const root = target.parentId ? (comments.find((c) => c.id === target.parentId) ?? target) : target

  const reply: ElementComment = {
    id: `cmt-${nanoid(10)}`,
    canvasId: root.canvasId,
    ...(root.frameId ? { frameId: root.frameId } : {}),
    ...(root.pageId ? { pageId: root.pageId } : {}),
    ...(root.elementId ? { elementId: root.elementId } : {}),
    snippet: root.snippet,
    ...(root.x !== undefined ? { x: root.x } : {}),
    ...(root.y !== undefined ? { y: root.y } : {}),
    ...(root.elementOrigin ? { elementOrigin: root.elementOrigin } : {}),
    from: input.from?.trim() || DEFAULT_ACTOR,
    text: input.text.trim(),
    at: Date.now(),
    parentId: root.id,
  }
  const next = [reply, ...comments].slice(0, 500)
  await writeWorkspaceComments(workspaceRoot, next)
  return reply
}

export async function resolveWorkspaceComment(
  workspaceRoot: string,
  commentId: string,
  resolvedBy = DEFAULT_ACTOR,
  explicitResolved?: boolean,
): Promise<ElementComment | null> {
  const comments = readWorkspaceComments(workspaceRoot)
  const idx = comments.findIndex((c) => c.id === commentId)
  if (idx === -1) return null
  const existing = comments[idx]!
  const currentlyResolved = Boolean(existing.resolvedAt)
  const nextResolved = explicitResolved !== undefined ? explicitResolved : !currentlyResolved

  const updated: ElementComment = { ...existing }
  if (nextResolved) {
    updated.resolvedAt = Date.now()
    updated.resolvedBy = resolvedBy
  } else {
    delete updated.resolvedAt
    delete updated.resolvedBy
  }
  comments[idx] = updated
  await writeWorkspaceComments(workspaceRoot, comments)
  return updated
}

export async function moveWorkspaceCommentAnchor(
  workspaceRoot: string,
  commentId: string,
  anchor: CommentAnchorInput,
): Promise<{ root: ElementComment; updated: ElementComment[] } | null> {
  const comments = readWorkspaceComments(workspaceRoot)
  const target = comments.find((c) => c.id === commentId)
  if (!target) return null
  const rootId = target.parentId ?? target.id
  const root = comments.find((c) => c.id === rootId && !c.parentId)
  if (!root) return null

  const applyAnchor = (c: ElementComment): ElementComment => {
    if ('frameId' in anchor) {
      const next: ElementComment = {
        ...c,
        frameId: anchor.frameId,
        snippet: anchor.snippet ?? c.snippet,
        x: anchor.x,
        y: anchor.y,
      }
      delete next.pageId
      if (anchor.elementId) next.elementId = anchor.elementId
      else delete next.elementId
      if (anchor.elementOrigin) next.elementOrigin = anchor.elementOrigin
      else delete next.elementOrigin
      return next
    }
    const next: ElementComment = {
      ...c,
      pageId: anchor.pageId,
      x: anchor.x,
      y: anchor.y,
      snippet: '',
    }
    delete next.frameId
    delete next.elementId
    delete next.elementOrigin
    return next
  }

  let updatedRoot: ElementComment | null = null
  const updated: ElementComment[] = []
  const next = comments.map((c) => {
    if (c.id === root.id) {
      updatedRoot = applyAnchor(c)
      updated.push(updatedRoot)
      return updatedRoot
    }
    if (c.parentId === root.id) {
      const reply = applyAnchor(c)
      updated.push(reply)
      return reply
    }
    return c
  })
  await writeWorkspaceComments(workspaceRoot, next)
  return updatedRoot ? { root: updatedRoot, updated } : null
}
