import { CAPTURE_PREFIX, pasteWebCapture } from '../lib/webCapture'
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { canEditOpenCanvas, pickedSelectors, roleOf, useStore } from '../lib/store'
import { followPageInUrl } from '../lib/pageUrl'
import { useCanvasDocumentTitle } from '../lib/canvasDocumentTitle'
import { takeSideButtons } from '../lib/sideButtons'
import { MOD_KEY, PRESENT_SHORTCUT_HINT, isControlTarget, isMenuTarget, isTypingTarget, pressedKey } from '../lib/keys'
import { enterSelection, exitSelection, selectSibling } from '../lib/selectionKeys'
import { dispatchActionKey, isCanvasChord, setActionHost, type ActionHost } from '../lib/actions/registry'
import { presentStartFrame } from '../lib/present'
import { canHideUi, hideUiHinted } from '../lib/hideUi'
import { connect, disconnect, sendWs } from '../lib/ws'
import { api } from '../lib/api'
import { navigate } from '../App'
import { Logo, RoscoMark } from '../components/Logo'
import { BarPill, TopBar, TopBarTitle, barIconBtn, barPillBtn, barPillIconBtn } from '../components/TopBar'
import { LivePresence } from '../components/LivePresence'
import { ensureTab, openExternal } from '../lib/desktop'
import { Stage } from '../components/Stage'
import { COMPONENT_DRAG_TYPE, dropComponent } from '../lib/components'
import { Inspector } from '../components/Inspector'
import { PagePanel } from '../components/PagePanel'
import { ElementPanel } from '../components/ElementPanel'
import { ActivityPanel } from '../components/ActivityPanel'
import { FloatingPromptTurn } from '../components/FloatingPromptTurn'
import { WorkingNow } from '../components/WorkingNow'
import { MobilePanelTabs, SideRail } from '../components/SideRail'
import { LayersPanel, LayersRailToggle } from '../components/LayersPanel'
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
  BrainIcon,
  CopyIcon,
  ExportIcon,
  GearIcon,
  LayersIcon,
  LinkIcon,
  MoreHorizontalIcon,
  PlayIcon,
  PrototypeModeIcon,
  XIcon,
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
import { Toast, ToastSpinner } from '../components/ui/toast'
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
import { SettingsModal } from '../components/SettingsModal'
import { NO_CANVAS, onViewCommand, syncViewMenu } from '../lib/viewMenu'
import { AGENTS_MIN, LAYERS_MIN, fitPanelWidths } from '../lib/panelWidths'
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
   Docked (Settings -> Appearance -> Canvas panels), the same pieces are
   columns flush with each other and the window's edges, and the stage
   itself fills the gap between them, rulers and all. */
const EDGE = 14
const ARROW_NUDGE: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
}
const LAYERS_W = 264
const RAIL_W = 40
const INSPECTOR_W = 244
/* the bar's height on desktop */
const BAR_H = 50
/* the docked bar is a flat strip, so it can sit a little tighter */
const DOCKED_BAR_H = 44
/* how far what floats over the canvas keeps from a docked column */
const FLOAT_GAP = 10
/* the narrowest stage docked panels squeeze it to, while their minimums allow */
const DOCKED_STAGE_MIN = 320
const AGENTS_W = 280
const PANEL_WIDTH_KEY = 'rosco:canvas-panel-widths'

function readPanelWidths(): { layers: number; agents: number } {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(PANEL_WIDTH_KEY) ?? 'null')
    if (saved && typeof saved === 'object' && 'layers' in saved && 'agents' in saved) {
      return {
        layers: typeof saved.layers === 'number' && Number.isFinite(saved.layers) ? saved.layers : LAYERS_W,
        agents: typeof saved.agents === 'number' && Number.isFinite(saved.agents) ? saved.agents : AGENTS_W,
      }
    }
  } catch {
    /* Unavailable or invalid storage must not prevent opening a canvas. */
  }
  return { layers: LAYERS_W, agents: AGENTS_W }
}

function readCssPx(name: string, fallback: number): number {
  if (typeof window === 'undefined') return fallback
  const raw = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
  if (!raw) return fallback
  const parsed = Number.parseFloat(raw)
  return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed) : fallback
}

function chromeLayout({
  layersOpen,
  propertiesShown,
  agentsOpen,
  layersWidth,
  agentsWidth,
  railWidth,
  docked,
}: {
  layersOpen: boolean
  propertiesShown: boolean
  agentsOpen: boolean
  layersWidth: number
  agentsWidth: number
  railWidth: number
  docked: boolean
}) {
  if (docked) {
    const toolRail = layersOpen ? layersWidth : railWidth
    const properties = agentsOpen ? agentsWidth : 0
    const island = propertiesShown ? properties + INSPECTOR_W : properties
    return { toolRail, properties, island, left: toolRail + railWidth, right: island + railWidth }
  }
  const toolRail = layersOpen ? EDGE + layersWidth + 12 : EDGE + railWidth + 10
  const properties = agentsOpen ? EDGE + agentsWidth + 8 : EDGE
  const island = propertiesShown ? properties + INSPECTOR_W + 10 : agentsOpen ? EDGE + agentsWidth + 10 : EDGE
  return { toolRail, properties, island, left: toolRail + railWidth + 16, right: island + railWidth + 10 }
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
  /* what the page reads of the canvas: never the whole object, which a drag
     replaces on every step */
  const loadedCanvasId = useStore((s) => (s.canvas?.id === canvasId ? canvasId : null))
  const canvasName = useStore((s) => s.canvas?.name)
  const fontScope = useStore((s) => s.canvas?.workspaceId ?? null)
  const workspace = useStore((s) => s.workspace)
  const aiUndo = useStore((s) => s.aiUndo)
  const floatingPromptOpen = useStore((s) => s.floatingPromptOpen)
  const missingTokenModalOpen = useStore((s) => s.missingTokenModalOpen)
  const connected = useStore((s) => s.connected)
  const presences = useStore((s) => s.presences)
  const selectedId = useStore((s) => s.selectedId)
  const select = useStore((s) => s.select)
  const role = useStore(roleOf)
  const readOnly = useStore((s) => guest || !canEditOpenCanvas(s))
  const isMobile = useIsMobile()
  const prototypeMode = useStore((s) => s.prototypeMode)
  const [panelWidths, setPanelWidths] = useState(readPanelWidths)
  const [uiMetrics, setUiMetrics] = useState(() => ({
    railWidth: readCssPx('--ui-rail-width', RAIL_W),
    leftDrawerWidth: readCssPx('--ui-left-drawer-width', LAYERS_W),
    rightDrawerWidth: readCssPx('--ui-right-drawer-width', AGENTS_W),
  }))
  const [viewportWidth, setViewportWidth] = useState(() => window.innerWidth)
  useEffect(() => {
    const updateWidth = () => setViewportWidth(window.innerWidth)
    window.addEventListener('resize', updateWidth)
    return () => window.removeEventListener('resize', updateWidth)
  }, [])
  useEffect(() => {
    const syncMetrics = () => {
      setUiMetrics({
        railWidth: readCssPx('--ui-rail-width', RAIL_W),
        leftDrawerWidth: readCssPx('--ui-left-drawer-width', LAYERS_W),
        rightDrawerWidth: readCssPx('--ui-right-drawer-width', AGENTS_W),
      })
    }
    syncMetrics()
    window.addEventListener('rosco:ui-theme-changed', syncMetrics)
    return () => window.removeEventListener('rosco:ui-theme-changed', syncMetrics)
  }, [])
  useEffect(() => {
    try {
      localStorage.setItem(PANEL_WIDTH_KEY, JSON.stringify(panelWidths))
    } catch {
      /* Resizing still works when preferences cannot be saved. */
    }
  }, [panelWidths])
  /* open on desktop for anyone signed in: an editor gets the Agents panel,
     a viewer or commenter its Comments tab alone (ActivityPanel). A guest has
     no panel at all — the team's conversation is not sent to them. */
  const [showActivity, setShowActivity] = useState(() => !guest && !window.matchMedia('(max-width: 900px)').matches)
  /* the frame the player was launched on, while presenting */
  const [presenting, setPresenting] = useState<string | null>(null)
  /* ⌘. acts only over the canvas view, outside PresentMode */
  const hideUiActive = canHideUi({ view: 'canvas', presenting: !!presenting })
  /* the tab's title needs the open canvas's id and name, and nothing else of it */
  const openCanvasId = useStore((s) => s.canvas?.id)
  const openCanvasName = useStore((s) => s.canvas?.name)
  useCanvasDocumentTitle(
    openCanvasId !== undefined && openCanvasName !== undefined ? { id: openCanvasId, name: openCanvasName } : null,
    canvasId,
  )
  /* Play starts on the selected frame, or on the page's flow start; the page
     holds only whether there is one, and the press works out which */
  const canPresent = useStore((s) => !!presentStartFrame(s.canvas, s.selectedId, s.activePageId))
  /* one label for the bar's Play button and the phone sheet's Present row */
  const presentLabel = selectedId
    ? t('canvas.presentFromFrame')
    : canPresent
      ? t('canvas.presentPrototype')
      : t('canvas.addFrameToPresent')
  const present = () => {
    const state = useStore.getState()
    const from = presentStartFrame(state.canvas, state.selectedId, state.activePageId)
    if (from) setPresenting(from)
  }
  const [exporting, setExporting] = useState<{ frames: Frame[]; selected: string[] } | null>(null)
  const [showMobileActions, setShowMobileActions] = useState(false)
  const [showMobileLayers, setShowMobileLayers] = useState(false)
  const [renaming, setRenaming] = useState(false)
  const [toast, setToast] = useState<string | null>(null)
  /* the action registry's surfaces: ⌘K, the shortcuts sheet, the find bar,
     the link dialog and a frame's version history */
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [shortcutsOpen, setShortcutsOpen] = useState(false)
  const [find, setFind] = useState<'find' | 'replace' | null>(null)
  const [findStep, setFindStep] = useState<{ dir: 1 | -1; at: number } | null>(null)
  const [linkOpen, setLinkOpen] = useState(false)
  const placeImageRef = useRef<HTMLInputElement>(null)
  const storeNotice = useStore((s) => s.notice)
  const canvasNotFound = useStore((s) => s.canvasNotFound)

  /* keep the desktop shell's tab label in step with the live canvas name.
     The store's canvas briefly lags a navigation (the previous page's data
     until this one's ws init lands), so only sync when it's really ours —
     otherwise closing a tab re-adds it from its own stale state. */
  useEffect(() => {
    if (loadedCanvasId && canvasName !== undefined) ensureTab(loadedCanvasId, canvasName)
  }, [loadedCanvasId, canvasName])

  /* the open page rides in the URL (?page=), so a reload or a shared link lands on it */
  useEffect(() => followPageInUrl(canvasId), [canvasId])
  /* a mouse's Back and Forward buttons do nothing on a canvas, as in Figma */
  useEffect(() => takeSideButtons(), [])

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

  /* Press Ctrl+A (or Cmd+A on Mac) outside typing/inline editors to open the stay-open floating prompt turn. */
  useEffect(() => {
    const isMac = MOD_KEY === '⌘'
    const isBlockedTarget = (target: EventTarget | null) =>
      isTypingTarget(target) ||
      isMenuTarget(target) ||
      target instanceof HTMLIFrameElement ||
      (target instanceof Element && target.closest('[role="dialog"]') !== null)

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat || e.altKey || e.shiftKey) return
      const modMatch = isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey
      if (!modMatch || pressedKey(e) !== 'a') return
      if (isBlockedTarget(e.target)) return
      const s = useStore.getState()
      if (presenting || guest || !canEditOpenCanvas(s) || s.floatingPromptOpen) return
      e.preventDefault()
      s.setFloatingPromptOpen(true)
    }

    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [guest, presenting])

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
    const carriesComponent = (e: DragEvent) => e.dataTransfer?.types.includes(COMPONENT_DRAG_TYPE) ?? false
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
    setShowActivity(true)
    if (state.uiHidden) state.toggleUiHidden()
    state.setPanelTab('tasks')
    state.requestComposerFocus()
  }

  /* lend the action registry what only this page holds, fresh every render */
  useEffect(() => {
    const host: ActionHost = {
      canvasId,
      guest,
      presenting: !!presenting,
      hideUiActive,
      agentsOpen: showActivity,
      openPalette: () => setPaletteOpen(true),
      openAgent,
      openShortcuts: () => setShortcutsOpen(true),
      goToFiles: () => navigate('/'),
      openDocs: () => {
        /* the desktop shell drops window.open, so it hands the page to the system browser */
        if (!openExternal(`${location.origin}/docs`)) window.open('/docs', '_blank', 'noopener,noreferrer')
      },
      openFind: (mode) => setFind((open) => (open === 'replace' ? open : mode)),
      findStep: (dir) => {
        setFind((open) => open ?? 'find')
        setFindStep({ dir, at: Date.now() })
      },
      openExport,
      openImport: () => useStore.getState().requestOpenPlugin('import-studio'),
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
      present,
      toggleHideUi,
      toggleAgents: () => setShowActivity((open) => !open),
    }
    setActionHost(host)
  })
  useEffect(() => () => setActionHost(null), [])

  /* a pending Memory suggestion gets its own toast beside the side panel;
     clicking it jumps to the Memory tab, ✕ mutes it for this session */
  const pendingProposal = useStore((s) => s.proposals.find((p) => p.status === 'pending'))
  const panelTab = useStore((s) => s.panelTab)
  const writeConflict = useStore((s) => s.writeConflict)
  const setWriteConflict = useStore((s) => s.setWriteConflict)
  const [mutedProposal, setMutedProposal] = useState<string | null>(null)

  /* a decision landing in Memory is invisible work — surface it as its own
     memory toast in the same top-right stack. Only decisions captured after
     this page loaded count, so the ws-init batch stays silent. The summarizer
     re-broadcasts the decision with a generalized summary a moment later; the
     upsert re-fires this effect and the toast text swaps in place. */
  const latestDecision = useStore((s) => s.decisions[0])
  const [decisionToast, setDecisionToast] = useState<string | null>(null)
  const loadedAt = useRef(0)
  const decisionToastTimer = useRef<number | null>(null)
  useEffect(() => {
    if (!loadedAt.current) loadedAt.current = Date.now()
    if (latestDecision && latestDecision.at > loadedAt.current) {
      const line = latestDecision.summary ?? latestDecision.text
      setDecisionToast(line.length > 64 ? line.slice(0, 61) + '…' : line)
      if (decisionToastTimer.current) window.clearTimeout(decisionToastTimer.current)
      decisionToastTimer.current = window.setTimeout(() => setDecisionToast(null), 6000)
    }
  }, [latestDecision])

  async function addFrame() {
    if (readOnly) return
    const n = (useStore.getState().canvas?.frames.length ?? 0) + 1
    const frame = await createCenteredFrame(canvasId, `Frame ${n}`, STARTER_HTML)
    select(frame.id)
  }

  const me = getIdentity()
  const others = useMemo(
    () => Object.values(presences).filter((p) => p.clientId !== me.clientId),
    [presences, me.clientId],
  )

  /* whether a frame is selected; the frame itself is read by the panel that shows it (SelectedFrame) */
  const frameSelected = useStore((s) => !!s.selectedId && !!s.canvas?.frames.some((f) => f.id === s.selectedId))
  /* the panel only shows when a frame-name click (or deep link) opened it —
     selecting a frame by clicking its surface must not slide it in */
  const inspectorOpen = useStore((s) => s.inspectorOpen)
  /* a right-click that selected the frame keeps the Inspector out until the
     context menu closes — it would slide in right under the open menu */
  const deferPanel = useStore((s) => !!s.ctxMenu?.deferPanel)
  const layersOpen = useStore((s) => s.layersOpen)
  /* ⌘. — the canvas view with nothing over it; the board and PresentMode keep their chrome */
  const uiHidden = useStore((s) => s.uiHidden) && hideUiActive
  /* the element panel takes the frame inspector's spot once a pick opens
     it; it follows the element selection until it is closed, and a person
     who closed it keeps it closed across picks (`propertiesClosed`) */
  const selectedElement = useStore((s) => s.selectedElement)
  const elementPanelOpen = useStore((s) => s.elementPanelOpen)
  const elementPicked = frameSelected && selectedElement?.frameId === selectedId
  const panelElement = elementPanelOpen && elementPicked ? selectedElement : null
  /* with nothing selected the slot is the page's own settings, once opened
     from the rail, until closed */
  const pagePanelOpen = useStore((s) => s.pagePanelOpen)
  const pageShown = !readOnly && !frameSelected && pagePanelOpen && !deferPanel
  /* the frame Inspector, the element panel or the Page panel, whichever has the slot */
  const propertiesShown = (!readOnly && frameSelected && !deferPanel && (!!panelElement || inspectorOpen)) || pageShown
  /* ⇧R docks the rulers on the canvas's top and left edges; the bar and the
     floating chrome step in past them (the same test Stage draws them by) */
  const rulers = useStore((s) => s.rulers)
  const chromeHidden = useStore((s) => s.uiHidden)
  const rulersShown = rulers && !chromeHidden && !isMobile
  /* docked panels: the stage sits between the columns, under a solid bar */
  const docked = usePanelLayout() === 'docked' && !isMobile
  const panelSurface = docked ? 'docked' : 'floating'
  /* docked, the rulers sit on the stage's own edges inside the columns, so
     nothing steps in past them */
  const rulerInset = rulersShown && !docked ? RULER_PX : 0
  const hasSelection = useStore((s) => s.selectedIds.length > 0)

  const fixedChrome = chromeLayout({
    layersOpen,
    propertiesShown,
    agentsOpen: showActivity,
    layersWidth: 0,
    agentsWidth: 0,
    railWidth: uiMetrics.railWidth,
    docked,
  })
  const layersDefaultWidth = uiMetrics.leftDrawerWidth
  const agentsDefaultWidth = uiMetrics.rightDrawerWidth
  const effectiveSavedWidths = {
    layers: panelWidths.layers === LAYERS_W ? layersDefaultWidth : panelWidths.layers,
    agents: panelWidths.agents === AGENTS_W ? agentsDefaultWidth : panelWidths.agents,
  }
  const effectiveLayersMin = Math.min(LAYERS_MIN, layersDefaultWidth)
  const effectiveAgentsMin = Math.min(AGENTS_MIN, agentsDefaultWidth)
  const panels = fitPanelWidths({
    saved: effectiveSavedWidths,
    viewport: viewportWidth,
    /* docked, the panels squeeze the stage itself, so it keeps a usable width */
    reserved: fixedChrome.left + fixedChrome.right + rulerInset + (docked ? DOCKED_STAGE_MIN : 0),
    layersOpen,
    agentsOpen: showActivity,
    layersMin: effectiveLayersMin,
    agentsMin: effectiveAgentsMin,
  })
  const layersWidth = panels.layers
  const agentsWidth = panels.agents
  const chrome = chromeLayout({
    layersOpen,
    propertiesShown,
    agentsOpen: showActivity,
    layersWidth,
    agentsWidth,
    railWidth: uiMetrics.railWidth,
    docked,
  })

  /* the desktop shell's View menu: its toggles act here, and it mirrors
     their state; leaving the canvas disables its canvas items */
  useEffect(
    () =>
      onViewCommand((command) => {
        const s = useStore.getState()
        if (command === 'rulers') s.toggleRulers()
        else if (command === 'ui' && hideUiActive) toggleHideUi()
        else if (command === 'layers') s.setLayersOpen(!s.layersOpen)
        else if (command === 'agents') setShowActivity((open) => !open)
      }),
    [hideUiActive], // eslint-disable-line react-hooks/exhaustive-deps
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
                const nodeId = info?.roscoId ?? (selector.startsWith('rosco:') ? selector.slice(5) : undefined)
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
      layers: layersOpen,
      agents: showActivity,
      selection: hasSelection,
    })
  }, [rulers, uiHidden, hideUiActive, layersOpen, showActivity, hasSelection])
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
    <div
      data-slot="app-shell"
      className="fixed inset-x-0 bottom-0 top-[var(--app-inset,0px)] bg-canvas [background-image:radial-gradient(circle,var(--dot)_1px,transparent_1px)] [background-size:20px_20px]"
      style={chromeVars}
    >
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
                  <span data-slot="brand-logo" className="inline-flex items-center">
                    <Logo className="size-[18px]" />
                  </span>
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
            <Tooltip label={canPresent ? `${presentLabel} · ${PRESENT_SHORTCUT_HINT}` : presentLabel} side="bottom">
              <span className="inline-flex">
                <Button
                  variant="bare"
                  size="icon-sm"
                  className={barPillIconBtn}
                  aria-label={t('canvas.presentPrototypeLabel')}
                  disabled={!canPresent}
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
      <div className="absolute inset-0 overflow-hidden">
        {find && !presenting && !uiHidden && <FindBar mode={find} step={findStep} onClose={() => setFind(null)} />}
        <ErrorBoundary>
          <Stage onAddFrame={addFrame} insets={stageInsets} bounds={stageBounds} docked={docked} />
        </ErrorBoundary>
        {!guest && <EmptyWorkspaceStarter onNotice={showToast} />}
        <div
          className={cn(
            'pointer-events-none absolute inset-x-0 bottom-0 top-[50px] max-md:top-14',
            uiHidden && 'hidden',
          )}
          /* panel offsets are measured from this layer, so moving it past
             the rulers moves every panel with it */
          style={rulerInset || docked ? { top: 'var(--chrome-top)', left: rulerInset } : undefined}
        >
          {/* a panel or card that fails outside its own Panel boundary takes
              the floating chrome down, not the board under it */}
          <ErrorBoundary>
            <div className="pointer-events-none absolute top-3.5 right-[var(--chrome-right)] z-30 flex flex-col items-end gap-2 transition-[right] duration-150 [&>*]:pointer-events-auto max-md:top-[56px] max-md:right-2 max-md:left-2">
              {writeConflict && (
                <div
                  data-slot="write-conflict-banner"
                  role="alert"
                  className="flex max-w-full items-center gap-2 rounded-[10px] border border-accent-ink/30 bg-surface px-3 py-1.5 text-[12px] text-ink shadow-pop sm:max-w-[360px]"
                >
                  <span className="min-w-0 flex-1 truncate" title={writeConflict.reason}>
                    {t('canvas.writeConflictTitle')}: {writeConflict.reason}
                  </span>
                  <Button
                    variant="bare"
                    size="sm"
                    className="h-6 rounded-[6px] px-2 text-[11px] font-medium text-brand"
                    onClick={() => {
                      const task = workspace?.workspaceRoot
                        ? api.switchWorkspace(workspace.workspaceRoot)
                        : api.getCanvas(canvasId).then((c) => useStore.getState().setCanvas(c))
                      void task.catch(() => {}).finally(() => setWriteConflict(null))
                    }}
                  >
                    {t('canvas.reloadDisk')}
                  </Button>
                  <Button
                    variant="bare"
                    size="icon-sm"
                    className="size-6 rounded-[6px] text-ink-faint"
                    aria-label={t('canvas.dismiss')}
                    title={t('canvas.dismiss')}
                    onClick={() => setWriteConflict(null)}
                  >
                    <XIcon className="size-3" />
                  </Button>
                </div>
              )}
              {pendingProposal && mutedProposal !== pendingProposal.id && !(showActivity && panelTab === 'memory') && (
                <div className="flex items-center rounded-[10px] bg-surface shadow-ring">
                  <Button
                    variant="bare"
                    className="h-8 pr-1 pl-3 text-[12px] font-medium text-ink hover:bg-transparent hover:text-ink"
                    onClick={() => {
                      useStore.getState().setPanelTab('memory')
                      setShowActivity(true)
                    }}
                  >
                    <RoscoMark size={12} /> {t('canvas.memorySuggestionReview')}
                  </Button>
                  <Button
                    variant="bare"
                    size="icon-sm"
                    className="mr-1 size-6 rounded-[6px] text-ink-faint"
                    title={t('canvas.hideForNow')}
                    aria-label={t('canvas.hideForNow')}
                    onClick={() => setMutedProposal(pendingProposal.id)}
                  >
                    <XIcon className="size-3" />
                  </Button>
                </div>
              )}
              {decisionToast && (
                <Button
                  variant="bare"
                  className="max-w-full items-center gap-2.5 whitespace-normal rounded-[12px] bg-surface px-3.5 py-2.5 text-left font-normal shadow-pop transition-shadow hover:bg-surface hover:shadow-ring-hover sm:max-w-[320px] [&_svg]:text-ink-soft"
                  title={t('canvas.openMemory')}
                  onClick={() => {
                    useStore.getState().setPanelTab('memory')
                    setShowActivity(true)
                    setDecisionToast(null)
                  }}
                >
                  <BrainIcon className="size-4" />
                  <span>
                    <b className="block text-[12.5px] font-medium text-ink">{t('canvas.savedToMemory')}</b>
                    <span className="mt-[1px] block text-[12px] leading-[1.4] text-ink-soft">{decisionToast}</span>
                  </span>
                </Button>
              )}
            </div>
            {/* the presence pill in the bar already carries each agent's status
                line; this per-agent stack is only for windows too narrow for it */}
            <WorkingNow style={{ left: chrome.left }} className="min-[1180px]:hidden" />
            {!isMobile &&
              !uiHidden &&
              (layersOpen ? (
                <LayersPanel
                  onAddFrame={addFrame}
                  surface={panelSurface}
                  resize={{
                    label: t('canvas.resizeLayers'),
                    edge: 'right',
                    width: layersWidth,
                    defaultWidth: layersDefaultWidth,
                    widthVar: '--ui-left-drawer-width',
                    min: effectiveLayersMin,
                    max: panels.layersMax,
                    /* the other panel keeps the width it shows, not a larger saved
                       one the window had squeezed */
                    onResize: (layers) =>
                      setPanelWidths((widths) => ({ layers, agents: showActivity ? panels.agents : widths.agents })),
                  }}
                />
              ) : (
                <LayersRailToggle docked={docked} />
              ))}
            {isMobile && !showActivity && !guest && (
              <MobilePanelTabs
                onOpen={(tab) => {
                  useStore.getState().setPanelTab(tab)
                  setShowActivity(true)
                }}
              />
            )}
            {!isMobile && !uiHidden && !readOnly && panelElement && !deferPanel && (
              <SelectedFrame>
                {(frame) => (
                  <ElementPanel
                    /* never keyed: picking the next element, in this frame or
                       another, swaps the values in place instead of remounting */
                    frame={frame}
                    selector={panelElement.selector}
                    surface={panelSurface}
                    style={{ right: chrome.properties }}
                  />
                )}
              </SelectedFrame>
            )}
            {!isMobile && !uiHidden && !readOnly && inspectorOpen && !panelElement && !deferPanel && (
              <SelectedFrame>
                {(frame) => <Inspector frame={frame} surface={panelSurface} style={{ right: chrome.properties }} />}
              </SelectedFrame>
            )}
            {!isMobile && !uiHidden && pageShown && (
              <PagePanel surface={panelSurface} style={{ right: chrome.properties }} />
            )}
            {!isMobile && !uiHidden && showActivity && (
              <ActivityPanel
                canvasId={canvasId}
                onClose={() => setShowActivity(false)}
                surface={panelSurface}
                style={{ right: docked ? 0 : EDGE }}
                resize={{
                  label: t('canvas.resizeAgents'),
                  edge: 'left',
                  width: agentsWidth,
                  defaultWidth: agentsDefaultWidth,
                  widthVar: '--ui-right-drawer-width',
                  min: effectiveAgentsMin,
                  max: panels.agentsMax,
                  onResize: (agents) =>
                    setPanelWidths((widths) => ({ agents, layers: layersOpen ? panels.layers : widths.layers })),
                }}
              />
            )}
            {!isMobile && (
              <SideRail
                style={{ right: chrome.island }}
                docked={docked}
                agentsOpen={showActivity}
                onToggleAgents={() => setShowActivity((open) => !open)}
                inspectorOpen={propertiesShown}
                inspectorAvailable={!readOnly}
                inspectTarget={frameSelected ? (elementPicked ? 'element' : 'frame') : 'page'}
                onToggleInspector={() => {
                  const s = useStore.getState()
                  if (!frameSelected) {
                    s.setPagePanelOpen(!s.pagePanelOpen)
                    return
                  }
                  if (propertiesShown) {
                    /* the element panel and the inspector share the slot —
                       hiding it closes whichever is showing */
                    s.closeProperties()
                  } else if (elementPicked) s.openElementPanel()
                  else s.openInspector()
                }}
                guest={guest}
              />
            )}
          </ErrorBoundary>
        </div>
      </div>

      {isMobile && (
        <>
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
              {/* the same glyphs as the desktop bar and islands; pages live
                  in the Layers sheet, as on desktop */}
              <div className="grid gap-2 p-4 [&_svg]:size-3.5 [&_svg]:text-ink-soft">
                <Button
                  variant="ghost"
                  className="h-11 justify-start gap-2.5 border-line bg-surface px-4"
                  onClick={() => {
                    setShowMobileActions(false)
                    setShowMobileLayers(true)
                  }}
                >
                  <LayersIcon /> {t('canvas.layers')}
                </Button>
                {/* the phone's tool strip has no room for the Edit / Prototype
                    switch, so Prototype mode toggles here */}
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
                {/* the bar's Play button, from the selected frame or the start */}
                <Button
                  variant="ghost"
                  className="h-11 justify-start gap-2.5 border-line bg-surface px-4"
                  disabled={!canPresent}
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
                    onClick={() => {
                      setShowMobileActions(false)
                      useStore.getState().openSettings('general')
                    }}
                  >
                    <GearIcon /> {t('shell.settings')}
                  </Button>
                )}
              </div>
            </SheetContent>
          </Sheet>
          <Sheet open={showMobileLayers && !uiHidden} onOpenChange={setShowMobileLayers}>
            <SheetContent
              side="bottom"
              showCloseButton={false}
              /* the first focusable is the panel's close button, whose
                 tooltip would pop on the sheet's auto-focus; the finger is
                 the focus on a phone anyway */
              onOpenAutoFocus={(e) => e.preventDefault()}
              className="max-h-[calc(100svh-56px)] gap-0 overflow-hidden rounded-t-panel border-line bg-surface p-0 shadow-pop data-[side=bottom]:h-[min(78svh,680px)]"
            >
              <SheetTitle className="sr-only">{t('canvas.layers')}</SheetTitle>
              <LayersPanel onAddFrame={addFrame} surface="inline" onClose={() => setShowMobileLayers(false)} />
            </SheetContent>
          </Sheet>
          {/* ⌘. closes both sheets (and their backdrops) for the moment only:
              the open state they read from is untouched, so they are back
              as they were when ⌘. restores the chrome */}
          <Sheet
            open={!readOnly && frameSelected && inspectorOpen && !deferPanel && !uiHidden}
            /* closing the sheet keeps the frame selected: tapping its name
               brings the properties back, as it first opened them */
            onOpenChange={(open) => {
              if (!open) useStore.getState().setInspectorOpen(false)
            }}
          >
            <SheetContent
              side="bottom"
              showCloseButton={false}
              /* no focus ring on the first tab or field as the sheet rises,
                 as in the Layers sheet: the finger is the focus on a phone */
              onOpenAutoFocus={(e) => e.preventDefault()}
              className="max-h-[calc(100svh-56px)] gap-0 overflow-hidden rounded-t-panel border-line bg-surface p-0 shadow-pop data-[side=bottom]:h-[min(78svh,680px)]"
            >
              <SheetTitle className="sr-only">{t('canvas.frameInspector')}</SheetTitle>
              <SelectedFrame>{(frame) => <Inspector frame={frame} surface="inline" />}</SelectedFrame>
            </SheetContent>
          </Sheet>
          <Sheet open={showActivity && !uiHidden} onOpenChange={setShowActivity}>
            <SheetContent
              side="bottom"
              showCloseButton={false}
              /* no focus ring on the first tab or field as the sheet rises,
                 as in the Layers sheet: the finger is the focus on a phone */
              onOpenAutoFocus={(e) => e.preventDefault()}
              className="max-h-[calc(100svh-56px)] gap-0 overflow-hidden rounded-t-panel border-line bg-surface p-0 shadow-pop data-[side=bottom]:h-[min(78svh,680px)]"
            >
              <SheetTitle className="sr-only">{t('canvas.canvasActivity')}</SheetTitle>
              <ActivityPanel canvasId={canvasId} onClose={() => setShowActivity(false)} surface="inline" />
            </SheetContent>
          </Sheet>
        </>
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
      {!guest && missingTokenModalOpen && (
        <MissingTokenModal onClose={() => useStore.getState().setMissingTokenModalOpen(false)} onNotice={showToast} />
      )}
      {!guest && !uiHidden && (
        <PluginDock canvasId={canvasId} docked={docked} rulerInset={rulerInset} onNotice={showToast} />
      )}
      {!guest && <SettingsModal onNotice={showToast} onOpenShortcuts={() => setShortcutsOpen(true)} />}
      {!readOnly && !presenting && (
        <FloatingPromptTurn
          canvasId={canvasId}
          open={floatingPromptOpen}
          onClose={() => useStore.getState().setFloatingPromptOpen(false)}
        />
      )}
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
      {toast ? (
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
  const name = useStore((s) => s.canvas?.name)
  return (
    <TopBarTitle
      pill
      readOnly={readOnly}
      loading={name === undefined}
      value={name ?? ''}
      onCommit={(next) => {
        const id = useStore.getState().canvas?.id
        if (!id) return
        api.renameCanvas(id, next).catch(console.error)
        useStore.getState().renameCanvasLocal(next)
      }}
    />
  )
}

/* The selected frame, read here and not in CanvasPage: a drag or resize
   replaces it on every step, and only the panel showing it should redraw. */
function SelectedFrame({ children }: { children: (frame: Frame) => ReactNode }) {
  const frame = useStore((s) => s.canvas?.frames.find((f) => f.id === s.selectedId))
  return frame ? children(frame) : null
}
