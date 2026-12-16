import { useMemo } from 'react'
import type { BatchPatchOperation } from '../../packages/local-contracts/src/index'
import { scopeFromTargets } from '../../shared/cardScope'
import type { DesignTokenInput } from '../../shared/designTokens'
import type { CardScope, CardTarget } from '../../shared/types'
import { api } from './api'
import { uploadImageFrames } from './frameClipboard'
import { t as translate, useT } from './i18n'
import { findLayer, layerName, layerTreeOf, type LayerKind } from './layers'
import {
  applyCopilotProposal,
  applyCopilotTokenProposal,
  applyCopilotToolCallsProposal,
  submitLocalCopilotPrompt,
  useLocalCopilot,
  type CopilotToolCallsProposal,
} from './localCopilot'
import { pickedSelectors, useStore, type ComposerSend } from './store'

/** the scope chip's label is cut here so a long text node never eats the row */
export const MAX_SCOPE_LABEL = 24
/** Bottom padding for the scrolling list right above the composer: the scope
 *  chip's row (34px: its 10px top padding and the 24px chip) floats over the
 *  end of that list, and 12px more keeps the last line off the chip's edge. */
export const SCOPE_ROW_CLEARANCE = 'pb-[46px]'
/** the field grows with the draft up to this many lines, then scrolls */
export const MAX_COMPOSER_LINES = 6
/** How long the "on it" confirmation stays up after a send. */
const SENT_NOTE_MS = 5000

export type PromptTarget = 'canvas' | 'app'

export interface ScopeChip {
  scope: CardScope
  /** what the chip reads: an element's "aside.rail", a frame's name */
  label: string
  kind: LayerKind | 'frame'
}

export interface SendPromptResult {
  target: PromptTarget
  summary: string
  usedScreenshot?: boolean
  assistantMessageId?: string
}

export function clip(text: string): string {
  return text.length > MAX_SCOPE_LABEL ? `${text.slice(0, MAX_SCOPE_LABEL - 1).trimEnd()}…` : text
}

export function resolvePromptRoute(
  rawText: string,
  defaultTarget: PromptTarget,
): { target: PromptTarget; prompt: string } {
  // Accept @app (and legacy @copilot alias) for Rosco app/studio UI & proposals, or @canvas for design mutations.
  const match = rawText.trim().match(/^@(canvas|app|copilot)(?:\s+([\s\S]*))?$/i)
  if (!match?.[1]) return { target: defaultTarget, prompt: rawText.trim() }
  const mention = match[1].toLowerCase()
  const target: PromptTarget = mention === 'app' || mention === 'copilot' ? 'app' : 'canvas'
  return { target, prompt: (match[2] ?? '').trim() }
}

export function inferTokenType(value: string): DesignTokenInput['type'] {
  const v = value.trim().toLowerCase()
  if (v.startsWith('#') || v.startsWith('rgb') || v.startsWith('hsl') || v.startsWith('oklch')) return 'color'
  if (v.endsWith('px') || v.endsWith('rem') || v.endsWith('em') || v.endsWith('%')) return 'spacing'
  return 'color'
}

export function parseDirectTokenCommand(prompt: string): { name: string; value: string } | null {
  const match = prompt.match(/^(?:(?:set|token)\s+)?(--[a-z0-9_-]+)\s*(?::|=|\s)\s*(.+)$/i)
  if (!match?.[1] || !match[2]) return null
  const name = match[1].trim()
  const value = match[2].trim().replace(/;$/, '')
  if (!name || !value) return null
  return { name, value }
}

export function parseDirectBatchPatch(
  prompt: string,
): { artifactId?: string; operations: BatchPatchOperation[] } | null {
  if (!prompt.startsWith('{') && !prompt.startsWith('[')) return null
  try {
    const parsed = JSON.parse(prompt) as unknown
    if (Array.isArray(parsed)) {
      const ops = parsed.filter((x): x is BatchPatchOperation =>
        Boolean(x && typeof x === 'object' && !Array.isArray(x)),
      )
      return ops.length > 0 ? { operations: ops } : null
    }
    if (parsed && typeof parsed === 'object') {
      const rec = parsed as Record<string, unknown>
      if (Array.isArray(rec.operations)) {
        const ops = rec.operations.filter((x): x is BatchPatchOperation =>
          Boolean(x && typeof x === 'object' && !Array.isArray(x)),
        )
        const artifactId =
          typeof rec.artifactId === 'string' && rec.artifactId.trim() ? rec.artifactId.trim() : undefined
        return ops.length > 0 ? { artifactId, operations: ops } : null
      }
    }
  } catch {
    /* not direct JSON */
  }
  return null
}

export function setComposerSendState(send: ComposerSend | null): void {
  useStore.getState().setComposerSend(send)
}

export function formatConciseReply(raw: string): string {
  const withoutCode = raw
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!withoutCode) return ''
  return withoutCode.length > 110 ? `${withoutCode.slice(0, 109).trimEnd()}…` : withoutCode
}

export function extractToolIntent(proposal: CopilotToolCallsProposal): string {
  for (let i = proposal.toolCalls.length - 1; i >= 0; i--) {
    const call = proposal.toolCalls[i]
    const intent = call?.args && typeof call.args.intent === 'string' ? call.args.intent.trim() : ''
    if (intent) return intent
  }
  return proposal.intent?.trim() || ''
}

export async function sendPrompt(args: {
  canvasId: string
  text: string
  target: PromptTarget
  files: File[]
  scope: CardScope | undefined
  scopeLabel?: string
  onOpenOverlay: () => void
  preserveDraft?: boolean
  conciseTurn?: boolean
}): Promise<SendPromptResult | null> {
  const { canvasId, text, target, files, scope, scopeLabel, onOpenOverlay, preserveDraft, conciseTurn } = args
  const store = useStore.getState()
  if (store.composerSend?.status === 'busy') return null
  const routed = resolvePromptRoute(text, target)
  if (!routed.prompt) return null

  const outboundPrompt = routed.prompt

  let summary = ''
  let usedScreenshot = false
  let assistantMessageId: string | undefined
  setComposerSendState({ canvasId, status: 'busy' })
  try {
    if (files.length > 0) {
      await uploadImageFrames(canvasId, files, { fallbackName: 'Attached image' })
    }
    if (!preserveDraft) store.setComposerDraft(canvasId, '')

    if (routed.target === 'app') {
      onOpenOverlay()
      await submitLocalCopilotPrompt({
        canvasId,
        prompt: outboundPrompt,
        scopeLabel,
        targetArtifactId: scope?.frameId,
        conciseTurn,
      })
      const latest = [...useLocalCopilot.getState().messages]
        .reverse()
        .find((m) => m.canvasId === canvasId && m.role === 'assistant')
      assistantMessageId = latest?.id
      usedScreenshot = Boolean(latest?.usedScreenshot)
      summary = formatConciseReply(latest?.text ?? '') || 'Replied'
    } else {
      const tokenCmd = parseDirectTokenCommand(routed.prompt)
      const directPatch = tokenCmd ? null : parseDirectBatchPatch(routed.prompt)
      const fallbackFrameId =
        scope?.frameId ?? store.selectedElement?.frameId ?? store.selectedId ?? store.canvas?.frames[0]?.id

      if (tokenCmd) {
        const exists = (store.canvas?.tokens ?? []).some((t) => t.name === tokenCmd.name)
        const intent = `Canvas prompt: ${tokenCmd.name} = ${tokenCmd.value}`
        const res = exists
          ? await api.setToken(canvasId, tokenCmd.name, { value: tokenCmd.value, intent })
          : await api.createTokens(
              canvasId,
              [{ name: tokenCmd.name, type: inferTokenType(tokenCmd.value), value: tokenCmd.value }],
              intent,
            )
        store.setTokensLocal(res.tokens, store.canvas?.tokenThemes ?? [])
        const undoState = await api.getAiUndo().catch(() => null)
        if (undoState) store.setAiUndo(undoState)
        store.bumpTokenTick()
        summary = `Updated token ${tokenCmd.name} = ${tokenCmd.value}`
        store.pushNotice(summary)
      } else if (directPatch && (directPatch.artifactId || fallbackFrameId)) {
        const artifactId = directPatch.artifactId ?? fallbackFrameId!
        const res = await api.batchPatch(
          artifactId,
          directPatch.operations,
          `Canvas prompt: ${routed.prompt.slice(0, 48)}`,
        )
        if (!res.ok) throw new Error(res.reason ?? 'Canvas patch failed')
        const undoState = await api.getAiUndo().catch(() => null)
        if (undoState) store.setAiUndo(undoState)
        store.bumpTokenTick()
        summary = `Applied ${directPatch.operations.length} canvas patch op(s)`
        store.pushNotice(summary)
      } else {
        await submitLocalCopilotPrompt({
          canvasId,
          prompt: outboundPrompt,
          scopeLabel,
          targetArtifactId: fallbackFrameId,
          conciseTurn,
          autoExecuteMutations: true,
        })
        const messages = useLocalCopilot.getState().messages
        const latest = [...messages].reverse().find((m) => m.canvasId === canvasId && m.role === 'assistant')
        assistantMessageId = latest?.id
        if (latest?.status === 'error') {
          throw new Error(latest.text || translate('panels.promptSendFailed'))
        }
        if (latest?.toolCallsProposal) {
          if (!latest.toolCallsProposal.applied) {
            await applyCopilotToolCallsProposal(latest.id, latest.toolCallsProposal)
          }
          usedScreenshot = Boolean(
            latest.usedScreenshot || latest.toolCallsProposal.toolCalls.some((c) => c.tool === 'capture_screenshot'),
          )
          summary =
            extractToolIntent(latest.toolCallsProposal) ||
            formatConciseReply(latest.text) ||
            `Applied ${latest.toolCallsProposal.toolCalls.length} MCP tool(s)`
        } else if (latest?.proposal) {
          if (!latest.proposal.applied) {
            await applyCopilotProposal(latest.id, latest.proposal)
          }
          usedScreenshot = Boolean(latest.usedScreenshot)
          summary = latest.proposal.intent || `Applied ${latest.proposal.operations.length} edit(s)`
        } else if (latest?.tokenProposal) {
          if (!latest.tokenProposal.applied) {
            await applyCopilotTokenProposal(latest.id, latest.tokenProposal)
          }
          usedScreenshot = Boolean(latest.usedScreenshot)
          summary = latest.tokenProposal.intent || 'Updated design tokens'
        } else if (latest) {
          onOpenOverlay()
          usedScreenshot = Boolean(latest.usedScreenshot)
          summary = formatConciseReply(latest.text) || 'Replied'
        }
      }
    }

    if (useStore.getState().composerSend?.status !== 'busy') return null
    const sent: ComposerSend = { canvasId, status: 'sent', at: Date.now() }
    setComposerSendState(sent)
    window.setTimeout(() => {
      if (useStore.getState().composerSend === sent) setComposerSendState(null)
    }, SENT_NOTE_MS)
    return { target: routed.target, summary, usedScreenshot, assistantMessageId }
  } catch (err) {
    console.error(err)
    setComposerSendState({
      canvasId,
      status: 'error',
      message: err instanceof Error ? err.message : translate('panels.promptSendFailed'),
      at: Date.now(),
    })
    return null
  }
}

/** Size the field to its draft, up to MAX_COMPOSER_LINES. */
export function autosize(ta: HTMLTextAreaElement): void {
  ta.style.height = 'auto'
  if (!ta.scrollHeight) return // not laid out (hidden, or a DOM without layout)
  const line = parseFloat(getComputedStyle(ta).lineHeight) || 20
  ta.style.height = `${Math.min(ta.scrollHeight, Math.round(line * MAX_COMPOSER_LINES))}px`
}

export function useScopeChip(dismissed: string | null): ScopeChip | null {
  const t = useT()
  const selectedIds = useStore((s) => s.selectedIds)
  const selectedElements = useStore((s) => s.selectedElements)
  const selectedId = useStore((s) => s.selectedId)
  const selectedElement = useStore((s) => s.selectedElement)
  const targetFrameId = selectedElement?.frameId ?? selectedId
  const frame = useStore((s) => (targetFrameId ? s.canvas?.frames.find((f) => f.id === targetFrameId) : undefined))

  return useMemo<ScopeChip | null>(() => {
    if (!frame) return null
    const targets: CardTarget[] = selectedIds.filter((id) => id !== frame.id).map((frameId) => ({ frameId }))
    if (selectedElement) {
      for (const selector of pickedSelectors({ selectedElement, selectedElements })) {
        targets.push({ frameId: frame.id, selector })
      }
    } else targets.push({ frameId: frame.id })
    const scope = scopeFromTargets(targets)!
    if (dismissed === JSON.stringify(scope)) return null
    if (scope.additionalTargets) {
      const label = selectedElement
        ? t('panels.promptSelectionCount', { count: targets.length })
        : t('rail.frameCount', { count: targets.length })
      return { scope, label, kind: selectedElement ? 'box' : 'frame' }
    }
    if (!selectedElement) return { scope, label: frame.name, kind: 'frame' }
    const node = findLayer(layerTreeOf(frame), selectedElement.selector)
    return {
      scope,
      label: node ? layerName(node) : (selectedElement.selector.split(' > ').at(-1) ?? ''),
      kind: node?.kind ?? 'box',
    }
  }, [frame, selectedIds, selectedElement, selectedElements, dismissed, t])
}
