import { CAPTURE_PREFIX, pasteWebCapture } from '../lib/webCapture'
import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { canEditOpenCanvas, pickedSelectors, roleOf, useStore } from '../lib/store'
import { followPageInUrl } from '../lib/pageUrl'
import { MOD_KEY, PRESENT_SHORTCUT_HINT, isControlTarget, isMenuTarget, isTypingTarget, pressedKey } from '../lib/keys'
import { enterSelection, exitSelection, selectSibling } from '../lib/selectionKeys'
import { dispatchActionKey, isCanvasChord, setActionHost, type ActionHost } from '../lib/actions/registry'
import { presentStartFrame } from '../lib/present'
import { canHideUi, hideUiHinted } from '../lib/hideUi'
import { connect, disconnect, sendWs } from '../lib/ws'
import { api } from '../lib/api'
import { navigate } from '../App'
import { DoopMark } from '../components/Logo'
import { BarPill, TopBar, TopBarTitle, barIconBtn, barPillBtn, barPillIconBtn } from '../components/TopBar'
import { LivePresence } from '../components/LivePresence'
import { ensureTab, openExternal } from '../lib/desktop'
import { CanvasStage } from '../components/CanvasStage'
import {
  COMPONENT_DRAG_TYPE,
  LIBRARY_COMPONENT_DRAG_TYPE,
  dropComponent,
  dropLibraryComponent,
  parseLibraryDrag,
} from '../lib/components'
import { ErrorBoundary } from '../components/ui/error-boundary'
import { ExportModal } from '../components/ExportModal'
import { pageFrames } from '../../shared/pages'
import type { Frame } from '../../shared/types'
import { PresentMode } from '../components/PresentMode'
import { CommandPalette } from '../components/CommandPalette'
import { MainMenu } from '../components/MainMenu'
import { ShortcutsSheet } from '../components/ShortcutsSheet'
import { FindBar } from '../components/FindBar'
import { LinkDialog } from '../components/LinkDialog'
import { FrameHistoryModal } from '../components/FrameHistoryModal'
import { getIdentity, setName } from '../lib/identity'
import {
  copyFrames,
  dropFiles,
  hasFrameClip,
  hasIncoming,
  pasteFrameCentered,
  pasteFilesCentered,
  splitIncoming,
  svgMarkupOf,
} from '../lib/frameClipboard'
import { clearHistory } from '../lib/history'
import { deleteSelection, nudgeSelection } from '../lib/layerEdits'
import { copyPicked, hasElementClip, pasteLayer } from '../lib/elementClipboard'
import { isCanvasClipboard, writeCanvasClipboard } from '../lib/canvasClipboard'
import { useIsMobile } from '../hooks/use-mobile'
import { cn } from '@/lib/utils'
import { Button } from '../components/ui/button'
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '../components/ui/sheet'
import { AuthCard, AuthCardText, AuthScreen } from '../components/ui/screen'
import {
  CopyIcon,
  ExportIcon,
  GearIcon,
  LinkIcon,
  MoreHorizontalIcon,
  PlayIcon,
  PrototypeModeIcon,
} from '../components/ui/icons'
import { Badge, badgeVariants } from '../components/ui/badge'
import { Pressable } from '../components/ui/pressable'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '../components/ui/dropdown-menu'
import { Input } from '../components/ui/input'
import { Field } from '../components/ui/field'
import { Toast, ToastAction, ToastSpinner } from '../components/ui/toast'
import { Tooltip } from '../components/ui/tooltip'
import { Modal, ModalActions, ModalLede, ModalTitle } from '../components/ui/modal'
import { createCenteredFrame } from '../lib/framePlacement'
import { inspectElement } from '../lib/frameBridge'
import { RULER_PX } from '../components/Rulers'
import { AiUndoButton } from '../components/AiUndoButton'
import { EmptyWorkspaceStarter, WorkspaceSwitcher } from '../components/WorkspaceSwitcher'
import { SessionHeaderControls } from '../components/SessionHeaderControls'
import { MissingTokenModal } from '../components/MissingTokenModal'
import { PluginDock } from '../components/PluginDock'
import { PluginSettingsModal } from '../components/PluginSettingsModal'
import { NO_CANVAS, onViewCommand, syncViewMenu } from '../lib/viewMenu'
import { loadCanvasFonts } from '../lib/customFonts'
import { t as translate, useT } from '../lib/i18n'
import { NO_INSETS, type StageInsets } from '../lib/viewFit'
import { usePanelLayout } from '../lib/panelLayout'

/* The floating chrome's geometry, in px from the canvas area's edges. The
   panels sit 14px in from the edge; on the right the resizable Agents panel
   always hugs the edge, the Inspector (244) opens to its left, and the icon
   islands (40) sit left of whatever is open. On the left the tool rail follows the Layers
   panel, or its collapsed 40px island. --chrome-left/--chrome-right
   mark where the open canvas begins and ends, for the zoom pill and toasts.
   With rulers on, the chrome layer starts RULER_PX further in on the top
   and left; --chrome-top and --rail-left include that, these offsets do not.
   Docked (Settings → Appearance → Canvas panels), the same pieces are
   columns flush with each other and the window's edges, and the stage
   itself fills the gap between them, rulers and all. */
const EDGE = 14
const ARROW_NUDGE: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
}
const LEFT_DOCK_W = 264
const RAIL_W = 40
const RIGHT_DOCK_W = 280
/* the bar's height on desktop */
const BAR_H = 50
/* the docked bar is a flat strip, so it can sit a little tighter */
const DOCKED_BAR_H = 44
/* how far what floats over the canvas keeps from a docked column */
const FLOAT_GAP = 10

function chromeLayout({ leftOpen, rightOpen, docked }: { leftOpen: boolean; rightOpen: boolean; docked: boolean }) {
  if (docked) {
    const toolRail = leftOpen ? LEFT_DOCK_W : RAIL_W
    const left = toolRail + RAIL_W
    const right = (rightOpen ? RIGHT_DOCK_W : 0) + RAIL_W
    return { toolRail, left, right }
  }
  const toolRail = leftOpen ? EDGE + LEFT_DOCK_W + 12 : EDGE + RAIL_W + 10
  const left = toolRail + RAIL_W + 16
  const right = (rightOpen ? EDGE + RIGHT_DOCK_W + 10 : EDGE) + RAIL_W + 10
  return { toolRail, left, right }
}

const STARTER_HTML = `<!doctype html>
<html>
<head>
<style>
  * { margin: 0; box-sizing: border-box; }
  body {
    font-family: system-ui, sans-serif;
    height: 100vh;
    display: grid;
    place-items: center;
    background: #fafafa;
    color: #999;
  }
</style>
</head>
<body>
  <p>Design me — edit the HTML, or ask an agent.</p>
</body>
</html>`

export function CanvasPage({
  canvasId,
  guest = false,
}: {
  canvasId: string
  guest?: boolean
  onSignUp?: () => void
  onSignIn?: () => void
}) {
  const t = useT()
  const canvas = useStore((s) => s.canvas)
  const workspace = useStore((s) => s.workspace)
  const aiUndo = useStore((s) => s.aiUndo)
  const missingTokenModalOpen = useStore((s) => s.missingTokenModalOpen)
  const connected = useStore((s) => s.connected)
  const presences = useStore((s) => s.presences)
  const selectedId = useStore((s) => s.selectedId)
  const select = useStore((s) => s.select)
  const role = useStore(roleOf)
  const readOnly = useStore((s) => guest || !canEditOpenCanvas(s))
  const isMobile = useIsMobile()
  const prototypeMode = useStore((s) => s.prototypeMode)
  const leftDockOpen = useStore((s) => s.layersOpen)
  const pluginDockOpen = useStore((s) => s.pluginDockOpen)
  const setPluginDockOpen = useStore((s) => s.setPluginDockOpen)
  const plugins = useStore((s) => s.plugins)
  /* the frame the player was launched on, while presenting */
  const [presenting, setPresenting] = useState<string | null>(null)
  /* ⌘. acts only over the canvas view, outside PresentMode */
  const hideUiActive = canHideUi({ view: 'canvas', presenting: !!presenting })
  const activePageId = useStore((s) => s.activePageId)
  /* Play starts on the selected frame, or on the page's flow start */
  const playFrom = useMemo(
    () => presentStartFrame(canvas, selectedId, activePageId),
    [selectedId, canvas, activePageId],
  )
  /* one label for the bar's Play button and the phone sheet's Present row */
  const presentLabel = selectedId
    ? t('canvas.presentFromFrame')
    : playFrom
      ? t('canvas.presentPrototype')
      : t('canvas.addFrameToPresent')
  const present = () => {
    if (playFrom) setPresenting(playFrom)
  }
  const [exporting, setExporting] = useState<{ frames: Frame[]; selected: string[] } | null>(null)
  const [showMobileActions, setShowMobileActions] = useState(false)
  const [renaming, setRenaming] = useState(false)
  const [toast, setToast] = useState<string | null>(null)
  /* the action registry's surfaces: ⌘K, the shortcuts sheet, the find bar,
     the link dialog and a frame's version history */
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [shortcutsOpen, setShortcutsOpen] = useState(false)
  const [find, setFind] = useState<'find' | 'replace' | null>(null)
  const [findStep, setFindStep] = useState<{ dir: 1 | -1; at: number } | null>(null)
  const [linkOpen, setLinkOpen] = useState(false)
  const [historyFrame, setHistoryFrame] = useState<Frame | null>(null)
  const placeImageRef = useRef<HTMLInputElement>(null)
  const storeNotice = useStore((s) => s.notice)
  const updateReady = useStore((s) => s.updateReady)
  const canvasNotFound = useStore((s) => s.canvasNotFound)

  /* keep the desktop shell's tab label in step with the live canvas name.
     The store's canvas briefly lags a navigation (the previous page's data
     until this one's ws init lands), so only sync when it's really ours —
     otherwise closing a tab re-adds it from its own stale state. */
  useEffect(() => {
    if (canvas?.id === canvasId) ensureTab(canvas.id, canvas.name)
  }, [canvas, canvasId])

  /* the open page rides in the URL (?page=), so a reload or a shared link lands on it */
  useEffect(() => followPageInUrl(canvasId), [canvasId])

  useEffect(() => {
    connect(canvasId, guest)
    return () => {
      disconnect()
      useStore.getState().setCanvas(null)
      useStore.getState().setPresences([])
      useStore.getState().setCanvasNotFound(false)
      select(null)
      useStore.getState().setTool('select')
      clearHistory()
    }
  }, [canvasId, guest, select])

  useEffect(() => {
    if (guest) return
    let cancelled = false
    void api
      .getLocalWorkspace()
      .then((info) => {
        if (cancelled) return
        useStore.getState().setWorkspace(info)
        useStore.getState().setAiUndo(info.aiUndo)
      })
      .catch(() => {
        /* ignore workspace fetch errors in standalone/guest shells */
      })
    return () => {
      cancelled = true
    }
  }, [guest])

  const prevWorkspaceRootRef = useRef<string | null>(null)
  useEffect(() => {
    const nextRoot = workspace?.workspaceRoot ?? null
    if (prevWorkspaceRootRef.current && nextRoot && prevWorkspaceRootRef.current !== nextRoot) {
      clearHistory()
    }
    prevWorkspaceRootRef.current = nextRoot
  }, [workspace?.workspaceRoot])

  /* the font library, again when the canvas moves between workspaces (its
     library is the workspace's) and on return to the tab, so a font
     uploaded in Settings in another tab shows up without a reload */
  const loadedCanvasId = canvas?.id === canvasId ? canvasId : null
  const fontScope = canvas?.workspaceId ?? null
  useEffect(() => {
    /* a guest's frames carry their faces already; the library is for the Design panel */
    if (!loadedCanvasId || guest) return
    loadCanvasFonts(loadedCanvasId)
    const refresh = () => {
      if (document.visibilityState === 'visible') loadCanvasFonts(loadedCanvasId)
    }
    document.addEventListener('visibilitychange', refresh)
    return () => document.removeEventListener('visibilitychange', refresh)
  }, [loadedCanvasId, fontScope, guest])

  /* broadcast which frame I'm focused on */
  useEffect(() => {
    sendWs({ type: 'editing', frameId: selectedId })
  }, [selectedId])

  /* the canvas's keyboard: every chord in the action registry (the ⌘K
     palette's commands), then the keys with rules of their own — ⌫, the
     selection walk on ↩ and Tab, the arrow nudge and Esc */
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const typing = isTypingTarget(e.target)
      /* an open menu has the keyboard, as in Figma: a letter is its
         typeahead and no shortcut runs. The canvas's own chords are still
         kept from the browser, and Backspace, "back" to some engines (below) */
      if (isMenuTarget(e.target)) {
        if (e.key === 'Backspace' || isCanvasChord(e)) e.preventDefault()
        return
      }
      if (dispatchActionKey(e, typing)) return
      if (typing) return
      /* a held ⌘X cuts once: the auto-repeat would cut the frame left
         selected around a cut element next, as a held ⌫ would */
      if ((e.metaKey || e.ctrlKey) && e.repeat && pressedKey(e) === 'x') {
        e.preventDefault()
        return
      }
      /* a picked element (from the canvas or the layers tree) is what ⌫
         removes — the frame it lives in only goes when nothing inside it is
         selected. Auto-repeat is ignored: a held key must not take the
         element and then, on the next repeat, the frame under it. The key is
         always claimed, deleted something or not: an unhandled Backspace is
         "back" to some engines (WebKitGTK, the Linux desktop app), and a
         canvas must never leave the page for it. */
      const canEdit = canEditOpenCanvas(useStore.getState())
      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault()
        if (canEdit && !e.repeat) deleteSelection()
      }
      /* Figma's walk of the selection: ↩ into it, ⇧↩ out to the parent, Tab
         and ⇧Tab along the siblings. Only the bare keys, and only when no
         control (a button, a menu, the Layers tree) has the keyboard — there
         ↩ presses and Tab moves focus, as they must. An unhandled key is left
         alone, so Tab still walks the chrome when nothing is selected. */
      const bare = !e.metaKey && !e.ctrlKey && !e.altKey
      if (bare && !presenting && (e.key === 'Enter' || e.key === 'Tab') && !isControlTarget(e.target)) {
        const moved =
          e.key === 'Enter' ? (e.shiftKey ? exitSelection() : enterSelection()) : selectSibling(e.shiftKey ? -1 : 1)
        if (moved) {
          e.preventDefault()
          return
        }
      }
      const nudge = ARROW_NUDGE[e.key]
      if (canEdit && nudge && !e.defaultPrevented && !e.metaKey && !e.ctrlKey && !e.altKey) {
        const step = e.shiftKey ? 10 : 1
        if (nudgeSelection(nudge[0] * step, nudge[1] * step)) e.preventDefault()
        return
      }
      if (e.key === 'Escape') {
        select(null)
        useStore.getState().setFollowing(null)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [canvasId, presenting]) // eslint-disable-line react-hooks/exhaustive-deps

  /* Native copy/cut/paste events let us write the selection's token and read
     clipboard images without asking for clipboard-read permission. */
  useEffect(() => {
    /* the picked elements, else the selected frames, onto the clipboard;
       false when there is nothing of the canvas's to take (text selected on
       the page, a field focused, nothing selected) */
    function writeSelection(e: ClipboardEvent, onWritten?: () => void): boolean {
      if (isTypingTarget(e.target) || isMenuTarget(e.target) || window.getSelection()?.toString() || !e.clipboardData)
        return false
      const state = useStore.getState()
      const picked = state.selectedElement
      const frame = state.canvas?.frames.find((f) => f.id === picked?.frameId)
      let copy: () => boolean | void
      if (picked) {
        if (!frame) return false
        const selectors = pickedSelectors(state)
        copy = () => copyPicked(frame, selectors)
      } else {
        const frames = state.canvas?.frames.filter((f) => state.selectedIds.includes(f.id)) ?? []
        if (!frames.length) return false
        copy = () => copyFrames(frames)
      }
      return writeCanvasClipboard(copy, e.clipboardData, onWritten)
    }
    function onCopy(e: ClipboardEvent) {
      if (writeSelection(e)) e.preventDefault()
    }
    /* ⌘X: copy, then remove what ⌫ would. Locked frames and layers stay put,
       as they do on ⌫, so cutting one only copies it; a reader's cut copies. */
    function onCut(e: ClipboardEvent) {
      const remove = canEditOpenCanvas(useStore.getState()) ? () => void deleteSelection() : undefined
      if (writeSelection(e, remove)) e.preventDefault()
    }
    function onPaste(e: ClipboardEvent) {
      if (isTypingTarget(e.target) || isMenuTarget(e.target)) return
      /* every paste lands a frame or a layer */
      if (!canEditOpenCanvas(useStore.getState())) return
      const captureText = e.clipboardData?.getData('text/plain') ?? ''
      if (captureText.startsWith(CAPTURE_PREFIX)) {
        e.preventDefault()
        void pasteWebCapture(canvasId, captureText).catch((error: Error) => {
          setToast(error.message)
          window.setTimeout(() => setToast(null), 4000)
        })
        return
      }
      /* bitmaps land as pictures, SVGs as editable shapes and PDFs as pages, in one row */
      const incoming = splitIncoming([...(e.clipboardData?.files ?? [])], svgMarkupOf(e.clipboardData))
      if (hasIncoming(incoming)) {
        e.preventDefault()
        pasteFilesCentered(canvasId, incoming).catch((err: Error) => {
          setToast(translate('canvas.pasteImageFailed', { error: err.message }))
          window.setTimeout(() => setToast(null), 4000)
        })
      } else if (isCanvasClipboard(e.clipboardData) && hasElementClip()) {
        e.preventDefault()
        const state = useStore.getState()
        const picked = state.selectedElement
        const frame = state.canvas?.frames.find((f) => f.id === (picked?.frameId ?? state.selectedId))
        if (frame) pasteLayer(frame, picked?.selector ?? null)
      } else if (isCanvasClipboard(e.clipboardData) && hasFrameClip()) {
        e.preventDefault()
        pasteFrameCentered(canvasId)
      }
    }
    window.addEventListener('copy', onCopy)
    window.addEventListener('cut', onCut)
    window.addEventListener('paste', onPaste)
    return () => {
      window.removeEventListener('copy', onCopy)
      window.removeEventListener('cut', onCut)
      window.removeEventListener('paste', onPaste)
    }
  }, [canvasId])

  /* Image, SVG and PDF files dragged in from the desktop land as frames
     centered on the drop point. Every file drag is claimed, so a drop the
     canvas cannot take (a viewer, a spreadsheet) is refused instead of the browser opening the file in
     place of the canvas; a drop the composer already took is left to it.
     While a file is over the page every frame keeps its shield up, or a
     frame being edited would swallow the drop in its iframe. Enter and leave
     fire for every element crossed, so a count tells when the drag is gone. */
  useEffect(() => {
    /* files from outside, or a component card from the Components panel; both
       need the frames' shields up so the drop reaches the window */
    const carriesComponent = (e: DragEvent) =>
      [COMPONENT_DRAG_TYPE, LIBRARY_COMPONENT_DRAG_TYPE].some((type) => e.dataTransfer?.types.includes(type))
    const carriesFiles = (e: DragEvent) => (e.dataTransfer?.types.includes('Files') ?? false) || carriesComponent(e)
    let depth = 0
    const setDragging = useStore.getState().setFileDragging
    function onDragEnter(e: DragEvent) {
      if (!carriesFiles(e)) return
      depth += 1
      setDragging(true)
    }
    function onDragLeave(e: DragEvent) {
      if (!carriesFiles(e)) return
      depth = Math.max(0, depth - 1)
      if (!depth) setDragging(false)
    }
    function endDrag() {
      depth = 0
      setDragging(false)
    }
    function onDragOver(e: DragEvent) {
      if (!carriesFiles(e) || e.defaultPrevented) return
      e.preventDefault()
      if (e.dataTransfer) e.dataTransfer.dropEffect = canEditOpenCanvas(useStore.getState()) ? 'copy' : 'none'
    }
    function onDrop(e: DragEvent) {
      endDrag()
      if (!carriesFiles(e) || e.defaultPrevented) return
      e.preventDefault()
      if (!canEditOpenCanvas(useStore.getState())) return
      const componentId = e.dataTransfer?.getData(COMPONENT_DRAG_TYPE)
      if (componentId) {
        void dropComponent(componentId, { x: e.clientX, y: e.clientY })
        return
      }
      /* a library's card: this canvas takes the component up on the drop, then places it */
      const libraryData = e.dataTransfer?.getData(LIBRARY_COMPONENT_DRAG_TYPE)
      if (libraryData) {
        const drag = parseLibraryDrag(libraryData)
        if (drag) void dropLibraryComponent(drag, { x: e.clientX, y: e.clientY })
        return
      }
      const incoming = splitIncoming([...(e.dataTransfer?.files ?? [])])
      if (!hasIncoming(incoming)) return
      dropFiles(canvasId, incoming, { x: e.clientX, y: e.clientY }).catch((err: Error) => {
        setToast(translate('canvas.dropImageFailed', { error: err.message }))
        window.setTimeout(() => setToast(null), 4000)
      })
    }
    window.addEventListener('dragenter', onDragEnter)
    window.addEventListener('dragleave', onDragLeave)
    window.addEventListener('dragover', onDragOver)
    window.addEventListener('drop', onDrop)
    window.addEventListener('dragend', endDrag)
    return () => {
      window.removeEventListener('dragenter', onDragEnter)
      window.removeEventListener('dragleave', onDragLeave)
      window.removeEventListener('dragover', onDragOver)
      window.removeEventListener('drop', onDrop)
      window.removeEventListener('dragend', endDrag)
      endDrag()
    }
  }, [canvasId])

  function showToast(msg: string) {
    setToast(msg)
    window.setTimeout(() => setToast(null), 2000)
  }

  /* ⌘. and View > Show/Hide UI: the first hide in a browser says how to undo it */
  function toggleHideUi() {
    useStore.getState().toggleUiHidden()
    if (useStore.getState().uiHidden && !hideUiHinted()) showToast(translate('canvas.uiHidden', { key: MOD_KEY }))
  }

  /* Export lists the page's frames, with the canvas selection pre-checked */
  function openExport() {
    const s = useStore.getState()
    if (!s.canvas) return
    const frames = s.activePageId ? pageFrames(s.canvas, s.activePageId) : s.canvas.frames
    setExporting({ frames, selected: s.selectedIds.filter((id) => frames.some((f) => f.id === id)) })
  }

  /* the agent's composer: ⌘/ (and / outside a field) opens the side panel on
     the Agents tab and puts the keyboard there. Asking for the composer ends
     ⌘. hide-UI — a field under `hidden` cannot take focus. */
  function openAgent() {
    const state = useStore.getState()
    /* the composer is an editor's: readers (and guests) have none */
    if (guest || !state.canvas || !canEditOpenCanvas(state)) return
    setPluginDockOpen(true)
    state.requestComposerFocus()
    if (state.uiHidden) state.toggleUiHidden()
  }

  /* lend the action registry what only this page holds, fresh every render */
  useEffect(() => {
    const host: ActionHost = {
      canvasId,
      guest,
      presenting: !!presenting,
      hideUiActive,
      agentsOpen: pluginDockOpen,
      openPalette: () => setPaletteOpen(true),
      openAgent,
      openShortcuts: () => setShortcutsOpen(true),
      goToFiles: () => navigate('/'),
      openDocs: () => {
        /* the desktop shell drops window.open, so it hands the page to the system browser */
        if (!openExternal(`${location.origin}/docs`)) window.open('/docs', '_blank', 'noopener,noreferrer')
      },
      contactSupport: () => {},
      openFind: (mode) => setFind((open) => (open === 'replace' ? open : mode)),
      findStep: (dir) => {
        setFind((open) => open ?? 'find')
        setFindStep({ dir, at: Date.now() })
      },
      openExport,
      openImport: () => {},
      openVersionHistory: () => {
        const s = useStore.getState()
        setHistoryFrame(s.canvas?.frames.find((f) => f.id === s.selectedId) ?? null)
      },
      openLink: () => setLinkOpen(true),
      placeImage: () => placeImageRef.current?.click(),
      newCanvas: () => {
        api
          .createCanvas('Untitled canvas', useStore.getState().canvas?.workspaceId)
          .then((made) => navigate(`/c/${made.id}`))
          .catch((err: Error) => showToast(err.message))
      },
      duplicateCanvas: () => {
        api
          .duplicateCanvas(canvasId)
          .then((made) => navigate(`/c/${made.id}`))
          .catch((err: Error) => showToast(err.message))
      },
      present: () => {
        const state = useStore.getState()
        const from = presentStartFrame(state.canvas, state.selectedId, state.activePageId)
        if (from) setPresenting(from)
      },
      toggleHideUi,
      toggleAgents: () => setPluginDockOpen(!useStore.getState().pluginDockOpen),
    }
    setActionHost(host)
  })
  useEffect(() => () => setActionHost(null), [])

  async function addFrame() {
    if (readOnly) return
    const n = (canvas?.frames.length ?? 0) + 1
    const frame = await createCenteredFrame(canvasId, `Frame ${n}`, STARTER_HTML)
    select(frame.id)
  }

  const me = getIdentity()
  const others = useMemo(
    () => Object.values(presences).filter((p) => p.clientId !== me.clientId),
    [presences, me.clientId],
  )

  const selectedElement = useStore((s) => s.selectedElement)
  const uiHidden = useStore((s) => s.uiHidden) && hideUiActive
  const rulers = useStore((s) => s.rulers)
  const chromeHidden = useStore((s) => s.uiHidden)
  const rulersShown = rulers && !chromeHidden && !isMobile
  const docked = usePanelLayout() === 'docked' && !isMobile
  const rulerInset = rulersShown && !docked ? RULER_PX : 0
  const hasSelection = useStore((s) => s.selectedIds.length > 0)
  const hasLeftPlugins = plugins.some((p) => p.enabled && (p.zone ?? 'right') === 'left')
  const hasRightPlugins = plugins.some((p) => p.enabled && (p.zone ?? 'right') === 'right')
  const chrome = chromeLayout({
    leftOpen: !guest && !isMobile && leftDockOpen && hasLeftPlugins,
    rightOpen: !guest && !isMobile && pluginDockOpen && hasRightPlugins,
    docked,
  })

  useEffect(
    () =>
      onViewCommand((command) => {
        const s = useStore.getState()
        if (command === 'rulers') s.toggleRulers()
        else if (command === 'ui' && hideUiActive) toggleHideUi()
        else if (command === 'layers') s.setLayersOpen(!s.layersOpen)
        else if (command === 'agents') setPluginDockOpen(!s.pluginDockOpen)
      }),
    [hideUiActive, setPluginDockOpen], // eslint-disable-line react-hooks/exhaustive-deps
  )
  const selectedIds = useStore((s) => s.selectedIds)
  const selectedElements = useStore((s) => s.selectedElements)

  useEffect(() => {
    let cancelled = false
    const syncSelection = async (): Promise<void> => {
      const frameId = selectedElement?.frameId ?? selectedIds[selectedIds.length - 1] ?? null
      const targetFrameId = selectedElement?.frameId ?? null
      const selectors = targetFrameId
        ? selectedElements.length > 0 && selectedElements.includes(selectedElement!.selector)
          ? selectedElements
          : [selectedElement!.selector]
        : []
      const nodes =
        targetFrameId === null
          ? []
          : await Promise.all(
              selectors.map(async (selector) => {
                let info: Awaited<ReturnType<typeof inspectElement>> = null
                try {
                  info = await inspectElement(targetFrameId, selector)
                } catch {
                  info = null
                }
                const nodeId = info?.doopId ?? (selector.startsWith('doop:') ? selector.slice(5) : undefined)
                return {
                  frameId: targetFrameId,
                  selector,
                  ...(nodeId ? { nodeId } : {}),
                  ...(info?.tag ? { tag: info.tag } : {}),
                }
              }),
            )
      if (cancelled) return
      try {
        await fetch('/api/selection', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            frameId,
            frameIds: selectedIds,
            nodes,
          }),
        })
      } catch {
        /* ignore selection sync errors */
      }
    }
    void syncSelection()
    return () => {
      cancelled = true
    }
  }, [selectedIds, selectedElement, selectedElements])

  useEffect(() => {
    syncViewMenu({
      canvas: true,
      rulers,
      ui: !uiHidden,
      uiToggle: hideUiActive,
      layers: leftDockOpen,
      agents: pluginDockOpen,
      selection: hasSelection,
    })
  }, [rulers, uiHidden, hideUiActive, leftDockOpen, pluginDockOpen, hasSelection])
  useEffect(() => () => syncViewMenu(NO_CANVAS), [])
  const chromeVars = {
    '--chrome-top': isMobile ? '0px' : `${(docked ? DOCKED_BAR_H : BAR_H) + rulerInset}px`,
    '--rail-left': `${chrome.toolRail + rulerInset}px`,
    /* what floats over the canvas (the zoom pill, toasts) keeps clear of a
       docked column's edge */
    '--chrome-left': `${chrome.left + (docked ? FLOAT_GAP : 0)}px`,
    '--chrome-right': `${chrome.right + (docked ? FLOAT_GAP : 0)}px`,
  } as CSSProperties
  /* what the bar and the floating chrome cover of the stage, which spans the
     whole window; phones open their panels as sheets over everything */
  const stageInsets: StageInsets =
    isMobile || uiHidden || docked
      ? NO_INSETS
      : { top: BAR_H + rulerInset, right: chrome.right, bottom: 0, left: chrome.left + rulerInset }
  /* docked, the stage is the gap between the bar and the columns; ⌘. gives
     it the whole window back */
  const stageBounds: StageInsets | undefined =
    docked && !uiHidden ? { top: DOCKED_BAR_H, right: chrome.right, bottom: 0, left: chrome.left } : undefined
  const meFace = {
    name: me.name,
    color: presences[me.clientId]?.color ?? 'var(--brand)',
  }

  /* the id in the URL isn't a canvas — a typo, a stale link, or one someone
     just deleted. Say so plainly rather than opening a canvas shell that
     can't load anything and never will. */
  if (canvasNotFound) {
    return (
      <AuthScreen>
        <AuthCard title={t('canvas.notFoundTitle')} align="center">
          <AuthCardText>{t('canvas.notFoundBody', { id: canvasId })}</AuthCardText>
          <Button className="self-center" onClick={() => navigate('/')}>
            {t('canvas.backToCanvases')}
          </Button>
        </AuthCard>
      </AuthScreen>
    )
  }

  return (
    <div className="fixed inset-x-0 bottom-0 top-[var(--app-inset,0px)] bg-canvas">
      {/* Floating pills over the canvas, which shows through the transparent
          bar: the title pill on the left, live presence centred, sharing on
          the right. Phones and tablets fold actions into the ••• sheet. ⌘. hides the chrome (this
          bar, the panels, the toolbars) with display:none rather than
          unmounting it, so what it holds — a composer draft, the expanded
          layers, a scroll position — is exactly as it was when ⌘. brings it
          back. */}
      {/* with rulers on, the top ruler takes the window's top edge and the
          bar's pills float below it */}
      <TopBar
        variant={docked ? 'docked' : 'canvas'}
        className={cn(uiHidden && 'hidden')}
        style={rulerInset ? { top: rulerInset, left: rulerInset } : undefined}
      >
        <div className="flex min-w-0 items-center gap-2">
          <BarPill className="min-w-0 gap-1 pr-3 pl-1">
            <MainMenu
              trigger={
                <Button
                  variant="bare"
                  size="icon-sm"
                  className={barPillIconBtn}
                  aria-label={t('actions.mainMenu')}
                  title={t('actions.mainMenu')}
                >
                  <DoopMark size={14} />
                </Button>
              }
            />
            <CanvasName readOnly={readOnly} />
            {readOnly && (
              <Badge tone="outline" title={t('canvas.readOnlyBadgeTitle')}>
                {role === 'comment' ? t('canvas.canComment') : t('canvas.viewOnly')}
              </Badge>
            )}
            <CanvasIdMenu canvasId={canvasId} onCopied={showToast} />
            {connected ? (
              /* nothing to save for someone who can only look */
              !readOnly && (
                <span className="ml-1 whitespace-nowrap text-ink-faint max-lg:hidden">{t('canvas.autoSaved')}</span>
              )
            ) : (
              <span className="ml-1 whitespace-nowrap text-accent-ink">{t('canvas.reconnecting')}</span>
            )}
          </BarPill>
          {!guest && (
            <BarPill>
              <WorkspaceSwitcher onNotice={showToast} />
            </BarPill>
          )}
          {!guest && (
            <BarPill className="max-md:hidden">
              <SessionHeaderControls onNotice={showToast} />
            </BarPill>
          )}
        </div>
        {/* the presence pill takes the bar's true centre from 1180px; below
            that the actions need it, so the pill sits in the room between the
            title and them, its status line truncating. A phone has no room. */}
        <div
          className={cn(
            'flex min-w-0 flex-1 justify-center max-sm:hidden min-[1180px]:absolute min-[1180px]:left-1/2 min-[1180px]:flex-none min-[1180px]:-translate-x-1/2',
            docked ? 'min-[1180px]:top-1' : 'min-[1180px]:top-3.5',
          )}
        >
          <LivePresence me={meFace} others={others} onRenameSelf={() => setRenaming(true)} />
        </div>
        <div className="ml-auto flex flex-none items-center gap-2 max-md:hidden">
          {!guest && aiUndo.count > 0 && (
            <BarPill>
              <AiUndoButton onNotice={showToast} />
            </BarPill>
          )}
          {!guest && (
            <BarPill>
              <Button variant="bare" className={barPillBtn} onClick={openExport} title={t('canvas.exportTitle')}>
                <ExportIcon className="size-3.5" />
                {t('canvas.export')}
              </Button>
            </BarPill>
          )}
          <BarPill>
            <Tooltip label={playFrom ? `${presentLabel} · ${PRESENT_SHORTCUT_HINT}` : presentLabel} side="bottom">
              <span className="inline-flex">
                <Button
                  variant="bare"
                  size="icon-sm"
                  className={barPillIconBtn}
                  aria-label={t('canvas.presentPrototypeLabel')}
                  disabled={!playFrom}
                  onClick={present}
                >
                  <PlayIcon className="size-3.5" />
                </Button>
              </span>
            </Tooltip>
          </BarPill>
        </div>
        <div className="ml-auto hidden shrink-0 items-center gap-1.5 max-md:flex">
          <Tooltip label={t('canvas.canvasActions')} side="bottom" align="end">
            <Button
              variant="ghost"
              size="icon"
              className={barIconBtn}
              aria-label={t('canvas.canvasActions')}
              onClick={() => setShowMobileActions(true)}
            >
              <MoreHorizontalIcon className="size-4" />
            </Button>
          </Tooltip>
        </div>
      </TopBar>

      {/* the canvas runs under the transparent top bar to the window's top
          edge; the floating chrome gets its own layer that starts below the
          bar, so every panel offset stays measured from there */}
      <div className="absolute inset-0 overflow-hidden" style={chromeVars}>
        {find && !presenting && !uiHidden && <FindBar mode={find} step={findStep} onClose={() => setFind(null)} />}
        <ErrorBoundary>
          <CanvasStage onAddFrame={addFrame} insets={stageInsets} bounds={stageBounds} docked={docked} />
        </ErrorBoundary>
        {!guest && <EmptyWorkspaceStarter onNotice={showToast} />}
      </div>

      {isMobile && (
        <Sheet open={showMobileActions} onOpenChange={setShowMobileActions}>
          <SheetContent
            side="bottom"
            className="gap-0 overflow-hidden rounded-t-panel border-line bg-surface p-0 pb-[env(safe-area-inset-bottom)] shadow-pop"
          >
            <div className="border-b border-line-soft px-5 py-4 pr-14">
              <SheetTitle className="text-heading font-semibold">{t('canvas.canvasActions')}</SheetTitle>
              <SheetDescription className="mt-1 text-copy text-ink-soft">
                {t('canvas.canvasActionsDescription')}
              </SheetDescription>
            </div>
            <div className="grid gap-2 p-4 [&_svg]:size-3.5 [&_svg]:text-ink-soft">
              {!guest && (
                <Button
                  variant="ghost"
                  className="h-11 justify-start gap-2.5 border-line bg-surface px-4"
                  onClick={() => {
                    setShowMobileActions(false)
                    setPluginDockOpen(true)
                  }}
                >
                  Plugins
                </Button>
              )}
              <Button
                variant="ghost"
                className="h-11 justify-start gap-2.5 border-line bg-surface px-4 aria-pressed:bg-paper-deep"
                aria-pressed={prototypeMode}
                onClick={() => {
                  setShowMobileActions(false)
                  useStore.getState().setPrototypeMode(!prototypeMode)
                }}
              >
                <PrototypeModeIcon /> {prototypeMode ? t('canvas.leavePrototypeMode') : t('canvas.prototypeMode')}
              </Button>
              <Button
                variant="ghost"
                className="h-11 justify-start gap-2.5 border-line bg-surface px-4"
                disabled={!playFrom}
                onClick={() => {
                  setShowMobileActions(false)
                  present()
                }}
              >
                <PlayIcon /> {presentLabel}
              </Button>
              {!guest && (
                <Button
                  variant="ghost"
                  className="h-11 justify-start gap-2.5 px-4 text-ink-soft"
                  onClick={() => navigate('/settings')}
                >
                  <GearIcon /> {t('shell.settings')}
                </Button>
              )}
            </div>
          </SheetContent>
        </Sheet>
      )}

      {renaming && <RenameSelfModal current={me.name} onClose={() => setRenaming(false)} />}
      {presenting && <PresentMode frameId={presenting} onClose={() => setPresenting(null)} />}
      {paletteOpen && (
        <CommandPalette
          onClose={() => setPaletteOpen(false)}
          onAsk={
            guest || readOnly
              ? null
              : (prompt) => {
                  useStore.getState().setComposerDraft(canvasId, prompt)
                  openAgent()
                }
          }
        />
      )}
      {shortcutsOpen && <ShortcutsSheet onClose={() => setShortcutsOpen(false)} />}
      {linkOpen && <LinkDialog onClose={() => setLinkOpen(false)} />}
      {historyFrame && <FrameHistoryModal frame={historyFrame} onClose={() => setHistoryFrame(null)} />}
      {!guest && missingTokenModalOpen && (
        <MissingTokenModal onClose={() => useStore.getState().setMissingTokenModalOpen(false)} onNotice={showToast} />
      )}
      {!guest && !uiHidden && (
        <PluginDock canvasId={canvasId} docked={docked} rulerInset={rulerInset} onNotice={showToast} />
      )}
      {!guest && <PluginSettingsModal onNotice={showToast} />}
      <Input
        ref={placeImageRef}
        type="file"
        accept="image/*,.svg,.pdf,application/pdf"
        multiple
        hidden
        tabIndex={-1}
        aria-hidden
        onChange={(e) => {
          const files = [...(e.target.files ?? [])]
          e.target.value = ''
          const incoming = splitIncoming(files)
          if (!hasIncoming(incoming)) return
          pasteFilesCentered(canvasId, incoming).catch((err: Error) =>
            showToast(translate('canvas.pasteImageFailed', { error: err.message })),
          )
        }}
      />
      {exporting && (
        <ExportModal
          frames={exporting.frames}
          initialSelection={exporting.selected}
          onClose={() => setExporting(null)}
        />
      )}
      {updateReady ? (
        <Toast>
          {t('canvas.appUpdated')}
          <ToastAction onClick={() => location.reload()}>{t('canvas.reload')}</ToastAction>
        </Toast>
      ) : toast ? (
        <Toast>{toast}</Toast>
      ) : (
        storeNotice && (
          <Toast>
            {storeNotice.busy && <ToastSpinner />}
            {storeNotice.text}
          </Toast>
        )
      )}
    </div>
  )
}

/** Your display name, the identity on your cursor and in the feed. */
function RenameSelfModal({ current, onClose }: { current: string; onClose: () => void }) {
  const t = useT()
  const [draft, setDraft] = useState(current)
  const clean = draft.trim()

  function save() {
    if (!clean || clean === current) return onClose()
    setName(clean)
    onClose()
  }

  return (
    <Modal size="sm" onClose={onClose}>
      <>
        <ModalTitle>{t('canvas.displayNameTitle')}</ModalTitle>
        <ModalLede>{t('canvas.displayNameLede')}</ModalLede>
        <Field className="mt-5" label={t('canvas.name')} labelVariant="form" htmlFor="display-name">
          <Input
            id="display-name"
            autoFocus
            value={draft}
            maxLength={60}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && save()}
          />
        </Field>
        <ModalActions>
          <Button variant="ghost" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button variant="primary" disabled={!clean || clean === current} onClick={save}>
            {t('canvas.saveName')}
          </Button>
        </ModalActions>
      </>
    </Modal>
  )
}

/* The id badge in the bar opens a menu that copies the id (what agents hand
   the MCP tools) or the canvas link. */
function CanvasIdMenu({ canvasId, onCopied }: { canvasId: string; onCopied: (msg: string) => void }) {
  const t = useT()
  async function copy(text: string, msg: string) {
    try {
      await navigator.clipboard.writeText(text)
      onCopied(msg)
    } catch {
      onCopied(t('canvas.copyFailed'))
    }
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        {/* Pressable forwards the trigger's ref (Badge does not), so the menu
            anchors to the badge and focus returns to it on close */}
        <Pressable
          layout="inline"
          focus="ring"
          aria-label={t('canvas.canvasIdMenu')}
          title={t('canvas.canvasIdTitle')}
          className={cn(badgeVariants({ interactive: true }), 'max-md:hidden data-[state=open]:bg-current/10')}
        >
          {canvasId}
        </Pressable>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="bottom" align="start" width="sm">
        <DropdownMenuItem onSelect={() => void copy(canvasId, t('canvas.idCopied'))}>
          <CopyIcon size="rail" />
          {t('canvas.copyId')}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => void copy(`${location.origin}/c/${canvasId}`, t('canvas.linkCopied'))}>
          <LinkIcon size="rail" />
          {t('canvas.copyLink')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/* The canvas title doubles as its rename field. */
function CanvasName({ readOnly }: { readOnly: boolean }) {
  const canvas = useStore((s) => s.canvas)
  return (
    <TopBarTitle
      pill
      readOnly={readOnly}
      loading={!canvas}
      value={canvas?.name ?? ''}
      onCommit={(name) => {
        if (!canvas) return
        api.renameCanvas(canvas.id, name).catch(console.error)
        useStore.getState().renameCanvasLocal(name)
      }}
    />
  )
}
