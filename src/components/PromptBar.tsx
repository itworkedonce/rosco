import { useEffect, useLayoutEffect, useRef, useState, type DragEvent, type KeyboardEvent } from 'react'
import { AiGenerate as Sparkles } from '@carbon/icons-react'
import { useAgentSettings } from '../lib/agentSettings'
import { useCopilotSettings } from '../lib/copilotSettings'
import { cancelLocalCopilotPrompt, probeCopilotEndpoint, useLocalCopilot } from '../lib/localCopilot'
import {
  SCOPE_ROW_CLEARANCE,
  autosize,
  clip,
  resolvePromptRoute,
  sendPrompt,
  setComposerSendState,
  useScopeChip,
  type PromptTarget,
} from '../lib/promptComposer'
import { useStore } from '../lib/store'
import { exceedsCardTargetLimit, MAX_CARD_TARGETS } from '../../shared/cardScope'
import { CopilotOverlay } from './CopilotOverlay'
import { LayerKindIcon } from './LayerKindIcon'
import { RoscoMark } from './Logo'
import { PromptTargetToggle } from './PromptTargetToggle'
import { useSkillMenu } from './SkillMenu'
import { Button } from './ui/button'
import { ArrowUpIcon, AttachmentIcon, BookOpenIcon, FrameIcon, XIcon } from './ui/icons'
import { Note } from './ui/note'
import { Textarea } from './ui/textarea'
import { Tooltip } from './ui/tooltip'
import { useT } from '@/lib/i18n'
import { cn } from '@/lib/utils'

export { SCOPE_ROW_CLEARANCE }
export type { PromptTarget }

/**
 * The canvas's front door to the resident team: the prompt composer
 * docked to the bottom of the Agents tab. It queues a board card without
 * anyone having to discover the board first; the tasks it starts show up in
 * the list above it.
 *
 * Screenshots and images attach via the paperclip (or a paste into the
 * field); on send they land on the canvas as reference frames and the card
 * carries their ids so the agent looks at them before designing.
 */

const MAX_ATTACHMENTS = 4
/** a ⌘/ older than this is ignored by a composer that mounts later */
const FOCUS_REQUEST_TTL_MS = 2000
const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024 // mirrors the server's asset cap

interface Attachment {
  file: File
  /** object URL for the thumbnail, revoked on removal/submit */
  preview: string
}

export function PromptBar({ canvasId }: { canvasId: string }) {
  const t = useT()
  const copilotSettings = useCopilotSettings()
  const agentSettings = useAgentSettings()
  const copilotMessages = useLocalCopilot((s) => s.messages.filter((m) => m.canvasId === canvasId))
  const endpointStatus = useLocalCopilot((s) => s.endpointStatus)
  const latencyMs = useLocalCopilot((s) => s.latencyMs)
  const focusAt = useStore((s) => s.composerFocusAt)
  const text = useStore((s) => s.composerDrafts[canvasId] ?? '')
  const setDraft = useStore((s) => s.setComposerDraft)
  const [target, setTarget] = useState<PromptTarget>('canvas')
  const [overlayOpen, setOverlayOpen] = useState(false)
  const effectiveTarget = resolvePromptRoute(text, target).target
  const barRef = useRef<HTMLDivElement>(null)
  /* this canvas's send only: another canvas's outcome is not ours to show */
  const send = useStore((s) => (s.composerSend?.canvasId === canvasId ? s.composerSend : null))
  const busy = send?.status === 'busy'
  const sent = send?.status === 'sent'
  const sendError = send?.status === 'error' ? send.message : null
  /* the selection is the prompt's scope until the chip is dismissed — × or
     Esc drops it entirely, no stepping up to the frame. Keyed on the scope
     so a new selection brings the chip back. */
  const [dismissed, setDismissed] = useState<string | null>(null)
  const chip = useScopeChip(dismissed)
  const [attachments, setAttachments] = useState<Attachment[]>([])
  /* attachment slips (too big, too many) — local and brief, unlike a failed
     send, which the store keeps until the draft changes */
  const [attachError, setAttachError] = useState<string | null>(null)
  /* an image file is being dragged over the composer */
  const [dropping, setDropping] = useState(false)
  const error = attachError ?? sendError
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const skillMenu = useSkillMenu({
    from: { canvasId },
    text,
    setText: (value) => setDraft(canvasId, value),
    inputRef,
    /* the store keeps the draft per canvas, so leaving to add a skill loses nothing */
    offerNew: true,
  })

  useLayoutEffect(() => {
    if (inputRef.current) autosize(inputRef.current)
  }, [text])

  /* ⌘/: the page has opened the panel on this tab — take the keyboard. The
     request is a timestamp so a composer mounted later (a tab switch some
     minutes on) does not re-run an old one. */
  useEffect(() => {
    if (focusAt && Date.now() - focusAt < FOCUS_REQUEST_TTL_MS) inputRef.current?.focus()
  }, [focusAt])

  useEffect(() => {
    void probeCopilotEndpoint()
  }, [copilotSettings.endpoint, agentSettings.activeProvider, agentSettings.providers])

  /* previews are object URLs — release whatever is still held on unmount
     (via a ref: an empty-deps cleanup would close over the first render) */
  const attachmentsRef = useRef(attachments)
  useEffect(() => {
    attachmentsRef.current = attachments
  }, [attachments])
  useEffect(() => () => attachmentsRef.current.forEach((a) => URL.revokeObjectURL(a.preview)), [])

  function showError(msg: string) {
    setAttachError(msg)
    window.setTimeout(() => setAttachError(null), 5000)
  }

  function addFiles(list: Iterable<File>) {
    const images = [...list].filter((f) => f.type.startsWith('image/'))
    if (!images.length) return
    const oversize = images.find((f) => f.size > MAX_ATTACHMENT_BYTES)
    const fitting = images.filter((f) => f.size <= MAX_ATTACHMENT_BYTES)
    const room = MAX_ATTACHMENTS - attachments.length
    if (oversize) showError(t('panels.promptTooBig', { name: oversize.name }))
    else if (fitting.length > room) showError(t('panels.promptTooMany', { count: MAX_ATTACHMENTS }))
    const ok = fitting.slice(0, Math.max(0, room))
    if (ok.length)
      setAttachments((cur) => [...cur, ...ok.map((file) => ({ file, preview: URL.createObjectURL(file) }))])
  }

  function removeAttachment(preview: string) {
    URL.revokeObjectURL(preview)
    setAttachments((cur) => cur.filter((a) => a.preview !== preview))
  }

  async function submit(prompt: string) {
    const clean = prompt.trim()
    if (!clean || busy) return
    if (exceedsCardTargetLimit(chip?.scope)) {
      showError(t('panels.promptTooManyTargets', { count: MAX_CARD_TARGETS }))
      return
    }
    const files = attachments.map((a) => a.file)
    await sendPrompt({
      canvasId,
      text: clean,
      target,
      files,
      scope: chip?.scope,
      scopeLabel: chip?.label,
      onOpenOverlay: () => setOverlayOpen(true),
    })
    /* the thumbnails go once the card is queued: the files were handed to
       the upload, and a failure keeps the text and the previews for a retry */
    if (useStore.getState().composerDrafts[canvasId] === '') {
      attachments.forEach((a) => URL.revokeObjectURL(a.preview))
      setAttachments([])
    }
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (skillMenu.onKeyDown(e)) return
    if (e.key === 'Escape' && chip) {
      e.preventDefault()
      setDismissed(JSON.stringify(chip.scope))
      return
    }
    /* Enter sends, ⇧Enter breaks the line; an Enter that commits an IME
       composition is neither */
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault()
      void submit(text)
    }
  }

  /* dropped images attach like pasted ones; claiming the drag keeps the
     canvas, which listens on the window, from turning it into frames */
  function onDragOver(e: DragEvent<HTMLDivElement>) {
    if (!e.dataTransfer.types.includes('Files')) return
    e.preventDefault()
    e.dataTransfer.dropEffect = busy ? 'none' : 'copy'
    setDropping(!busy)
  }

  function onDragLeave(e: DragEvent<HTMLDivElement>) {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropping(false)
  }

  function onDrop(e: DragEvent<HTMLDivElement>) {
    if (!e.dataTransfer.types.includes('Files')) return
    e.preventDefault()
    setDropping(false)
    if (!busy) addFiles(e.dataTransfer.files)
  }

  return (
    <div
      ref={barRef}
      data-slot="prompt-bar"
      className={cn(
        'relative flex shrink-0 flex-col gap-1.5 border-t border-[var(--ui-border-color)] bg-[var(--ui-surface-bg)] px-[var(--ui-panel-padding,12px)] pt-2.5 pb-2',
        /* the chip's row above carries the composer's top edge */
        chip && 'border-t-transparent',
        dropping && 'bg-paper-deep',
      )}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      {/* the scope chip floats above the composer over the strip the
          conversation keeps clear at its end (SCOPE_ROW_CLEARANCE), so picking
          an element or a frame moves nothing in the panel: the composer
          grows upward over empty space instead of pushing the chat */}
      {chip && (
        <div
          className={cn(
            'absolute inset-x-0 bottom-full flex border-t border-[var(--ui-border-color)] bg-[var(--ui-surface-bg)] px-[var(--ui-panel-padding,12px)] pt-2.5',
            dropping && 'bg-paper-deep',
          )}
        >
          <span
            className="flex h-6 min-w-0 max-w-full items-center gap-1.5 rounded-row bg-paper pr-1 pl-2 font-mono text-label text-ink shadow-ring"
            title={
              chip.scope.additionalTargets
                ? chip.label
                : chip.kind === 'frame'
                  ? t('panels.promptScopedFrame', { name: chip.label })
                  : t('panels.promptScopedElement', { name: chip.label || t('panels.promptElement') })
            }
          >
            <span className="flex-none text-ink-faint">
              {chip.kind === 'frame' ? <FrameIcon className="size-3.5" /> : <LayerKindIcon kind={chip.kind} />}
            </span>
            <span className="min-w-0 truncate">{clip(chip.label || t('panels.promptElement'))}</span>
            <Button
              variant="bare"
              className="size-4 flex-none justify-center rounded-tag p-0 text-ink-faint hover:bg-paper-deep hover:text-ink"
              aria-label={
                chip.scope.additionalTargets
                  ? t('panels.promptRemoveSelectionScope')
                  : chip.kind === 'frame'
                    ? t('panels.promptRemoveFrameScope')
                    : t('panels.promptRemoveElementScope')
              }
              disabled={busy}
              onClick={() => setDismissed(JSON.stringify(chip.scope))}
            >
              <XIcon className="size-3" aria-hidden />
            </Button>
          </span>
        </div>
      )}
      {attachments.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {attachments.map((a) => (
            <div key={a.preview} className="relative h-11 w-11 overflow-hidden rounded-[7px] bg-paper shadow-ring">
              <img src={a.preview} alt={a.file.name} className="block h-full w-full object-cover" />
              <Button
                variant="bare"
                className="absolute right-0.5 top-0.5 size-4 justify-center rounded-full bg-black/55 p-0 text-xs leading-none text-white hover:bg-black/70 hover:text-white"
                aria-label={t('panels.promptRemoveAttachment', { name: a.file.name })}
                disabled={busy}
                onClick={() => removeAttachment(a.preview)}
              >
                <XIcon size={10} />
              </Button>
            </div>
          ))}
        </div>
      )}
      <form
        className="relative rounded-card"
        onSubmit={(e) => {
          e.preventDefault()
          void submit(text)
        }}
      >
        <input
          ref={fileRef}
          type="file"
          accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml"
          multiple
          hidden
          onChange={(e) => {
            addFiles(e.target.files ?? [])
            e.target.value = '' // same file can be re-picked after removal
          }}
        />
        {skillMenu.menu}
        <Textarea
          ref={inputRef}
          variant="bare"
          rows={1}
          aria-label={t('panels.promptAria')}
          className="block overflow-y-auto px-0.5 text-[12.5px] leading-[1.45] placeholder:text-ink-ghost md:text-[12.5px]"
          value={text}
          disabled={busy}
          placeholder={
            chip
              ? chip.kind === 'frame'
                ? t('panels.promptPlaceholderFrame')
                : t('panels.promptPlaceholderElement')
              : t('panels.promptPlaceholder')
          }
          {...skillMenu.inputProps}
          onKeyDown={onKeyDown}
          onPaste={(e) => {
            const images = [...(e.clipboardData?.files ?? [])].filter((f) => f.type.startsWith('image/'))
            if (images.length) {
              e.preventDefault()
              addFiles(images)
            }
          }}
        />
        <div className="mt-2 flex items-center gap-1">
          <Button
            variant="bare"
            size="icon-sm"
            className="size-7 rounded-row text-ink-faint hover:bg-paper-deep hover:text-ink"
            aria-label={t('panels.promptAttach')}
            title={t('panels.promptAttachTitle')}
            disabled={busy}
            onClick={() => fileRef.current?.click()}
          >
            <AttachmentIcon className="size-3.5" />
          </Button>
          <Button
            variant="bare"
            size="icon-sm"
            className="size-7 rounded-row text-ink-faint hover:bg-paper-deep hover:text-ink"
            aria-label={t('skills.menuLabel')}
            title={t('skills.menuButton')}
            disabled={busy}
            /* keep the field's caret: the / goes where the person was typing */
            onMouseDown={(e) => e.preventDefault()}
            onClick={skillMenu.openMenu}
          >
            <BookOpenIcon className="size-3.5" />
          </Button>
          <PromptTargetToggle
            effectiveTarget={effectiveTarget}
            disabled={busy}
            onToggle={() => setTarget((cur) => (cur === 'canvas' ? 'app' : 'canvas'))}
          />
          {copilotMessages.length > 0 && (
            <Button
              variant="bare"
              size="sm"
              className={cn(
                'h-6 gap-1 rounded-tag px-1.5 text-micro transition-colors',
                overlayOpen ? 'bg-paper-deep text-ink' : 'text-ink-faint hover:bg-paper-deep hover:text-ink',
              )}
              title="Toggle Rosco responses overlay"
              aria-label="Toggle Rosco responses overlay"
              aria-expanded={overlayOpen}
              onClick={() => setOverlayOpen((v) => !v)}
            >
              <Sparkles className="size-3 text-brand" />
              <span className="font-mono">{copilotMessages.length}</span>
            </Button>
          )}
          <span className="flex-1" />
          <Button
            variant="bare"
            size="sm"
            className="h-6 max-w-[140px] gap-1.5 rounded-tag px-2 text-micro text-ink-faint transition-colors hover:bg-paper-deep hover:text-ink"
            title={`Active Rosco model (${copilotSettings.model}) — open Agents settings`}
            aria-label={`Configure Rosco model ${copilotSettings.model}`}
            onClick={() => useStore.getState().openSettings('agents')}
          >
            <span
              className={cn(
                'size-1.5 shrink-0 rounded-full',
                endpointStatus === 'ready'
                  ? 'bg-success'
                  : endpointStatus === 'offline'
                    ? 'bg-accent-ink'
                    : endpointStatus === 'key-required'
                      ? 'bg-warning'
                      : endpointStatus === 'checking'
                        ? 'bg-brand animate-pulse'
                        : 'bg-ink-faint',
              )}
            />
            <span className="truncate font-mono">{copilotSettings.model}</span>
            {endpointStatus === 'ready' && latencyMs !== null && (
              <span className="shrink-0 font-mono text-ink-ghost">{latencyMs}ms</span>
            )}
          </Button>
          {busy ? (
            <Tooltip label="Cancel prompt" side="top" align="end">
              <Button
                variant="ghost"
                size="icon-sm"
                className="size-7 rounded-row"
                type="button"
                aria-label="Cancel prompt"
                onClick={() => {
                  cancelLocalCopilotPrompt()
                  setComposerSendState(null)
                }}
              >
                <XIcon className="size-3.5" strokeWidth={1.7} />
              </Button>
            </Tooltip>
          ) : (
            <Tooltip label={t('panels.promptSendTooltip')} side="top" align="end">
              <span
                className="inline-flex rounded-row focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink-faint"
                tabIndex={!text.trim() ? 0 : -1}
              >
                <Button
                  variant="primary"
                  size="icon-sm"
                  className="size-7 rounded-row"
                  type="submit"
                  aria-label={t('panels.promptSend')}
                  disabled={!text.trim()}
                >
                  <ArrowUpIcon className="size-3.5" strokeWidth={1.6} />
                </Button>
              </span>
            </Tooltip>
          )}
        </div>
      </form>
      {(error || sent) && (
        <div className="text-[11px] leading-[1.4]">
          {error ? (
            <Note tone="error" size="sm" className="text-[11px]">
              {error}
            </Note>
          ) : (
            <Note size="sm" className="text-[11px] text-ink-soft">
              <RoscoMark size={11} /> {t('panels.promptSent')}
            </Note>
          )}
        </div>
      )}
      <CopilotOverlay canvasId={canvasId} open={overlayOpen} anchorRef={barRef} onClose={() => setOverlayOpen(false)} />
    </div>
  )
}
