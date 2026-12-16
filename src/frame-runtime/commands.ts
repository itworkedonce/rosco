import type { DropTarget } from '../lib/layers'
import { setBleed, viewX } from './bleed'
import {
  adoptRuntimePort,
  apply,
  editorWindow,
  hasOwn,
  isTrusted,
  readMessageData,
  readMessageSource,
  runtimePort,
  sendToEditor,
} from './channel'
import { isLocked, styleTarget } from './dom'
import { layerPlacement, moveTarget, placementOrigin } from './drop'
import { activate, activeEl, candidate, deactivate, editing, editsSent, placeCaret, selectAllIn, setEdit } from './edit'
import { designRect, elementGeometry, ownRotation, renderedBox, sizable } from './geometry'
import {
  contextHit,
  describe,
  drawingHit,
  hitInfo,
  hoverProbe,
  linkHrefAt,
  measure,
  moveHit,
  probe,
  probeTarget,
  textHoverProbe,
} from './hit'
import { imageCropTarget, replaceImage, setCropEditing, type ImageCropQuery, type ImageFill } from './images'
import { inspect, rootFill } from './inspect'
import { render } from './morph'
import { editGeometry, type GeometryCommand } from './move'
import { pathInfo, setMovingDrawing, setPathEditing } from './paths'
import { protoHtmlChanged } from './proto'
import { exportSnapshot } from './serialize'
import { setCanvasCursor, setOutlines } from './sheets'
import {
  applyStyle,
  beginPanelEdit,
  beginStyleEdit,
  endStyleEdit,
  flushStyleSave,
  panelEditFor,
  styleSavePending,
} from './styles'
import { firstTextRun, formatLayers, formatText, runDecoration } from './text'
import type { Rect, StylePatch } from './types'

/* The editor drives this document with `rosco:*` messages; a request
   `rosco:<name>` is answered with `rosco:<name>-result` and the same reqId.
   The message types are the editor's (src/lib/frameBridge.ts and
   FrameView.tsx); the fields below are read as the editor sends them, each
   checked where the handler always checked it. */
interface Command {
  type: unknown
  reqId?: unknown
  selector?: unknown
  targets?: unknown
  selectors?: unknown
  selected?: unknown
  x: number
  y: number
  dx?: number
  dy?: number
  on?: unknown
  px?: unknown
  properties?: unknown
  fromTextRun?: unknown
  styles?: unknown
  uniformText?: unknown
  image?: Partial<ImageFill> | null
  url?: unknown
  edit?: GeometryCommand | null
  phase?: unknown
  followers?: unknown
  html?: unknown
  /** rosco:html: the edit a document built from one of ours was made from */
  basis?: unknown
  command?: unknown
  id?: unknown
  cursor?: unknown
  name?: unknown
  elementId?: unknown
  kind?: unknown
  hidden?: unknown
  locked?: unknown
  grouped?: unknown
  standalone?: unknown
  caret?: unknown
  text?: unknown
  target?: DropTarget | null
  at?: Rect | null
}

/** the document's look changed outside a render: the editor refreshes what it measured */
function notifyFrameUpdated(): void {
  parent.postMessage({ type: 'rosco:frame-updated' }, '*')
}

export function installFrameUpdates(): void {
  document.fonts.addEventListener('loadingdone', notifyFrameUpdated)
  /* A linked sheet can declare unused faces without loading any font files.
     Capture its non-bubbling load event, including links added by later renders. */
  document.addEventListener(
    'load',
    (ev) => {
      const el = ev.target as Element | null
      if (
        el &&
        (el.tagName === 'IMG' || (el.tagName === 'LINK' && (el as HTMLLinkElement).relList.contains('stylesheet')))
      )
        notifyFrameUpdated()
    },
    true,
  )
}

/* a computed style per property, a text run's own where asked: what
   ⌥⌘C copies */
function computedValues(selector: unknown, properties: unknown[], fromTextRun: boolean): Record<string, string> | null {
  const computedEl = styleTarget(selector)
  if (!computedEl) return null
  const run = fromTextRun ? firstTextRun(computedEl) : computedEl
  const cs = getComputedStyle(run)
  const values: Record<string, string> = {}
  properties.forEach((name) => {
    values[name as string] =
      name === 'text-decoration-line' && run !== computedEl
        ? runDecoration(run, computedEl)
        : cs.getPropertyValue(name as string)
  })
  return values
}

/* every picked layer that can move moves by the same delta, a picked
   parent carrying its picked descendants */
function nudge(selectors: unknown[], dx: number | undefined, dy: number | undefined): boolean {
  const movable = selectors
    .map((selector) => {
      try {
        return { selector, el: document.querySelector(selector as string) }
      } catch {
        return { selector, el: null }
      }
    })
    .filter((p): p is { selector: unknown; el: Element } => !!p.el && elementGeometry(p.el).enabled)
  const moved = movable
    .filter((p) => !movable.some((other) => other.el !== p.el && other.el.contains(p.el)))
    .map((p) => editGeometry(p.selector, { kind: 'nudge', dx, dy }))
  return moved.indexOf(true) !== -1
}

/* a ⌘-clicked #link: to the element it names, or the top for a bare # */
function scrollToAnchor(id: string): void {
  let anchorId = id
  try {
    anchorId = decodeURIComponent(id)
  } catch {
    /* keep it as written */
  }
  /* as a browser does: an element named so wins, even one named top */
  const anchorEl = anchorId ? document.getElementById(anchorId) || document.getElementsByName(anchorId)[0] : null
  if (anchorEl) anchorEl.scrollIntoView({ behavior: 'smooth', block: 'start' })
  else if (!anchorId || anchorId === 'top') window.scrollTo({ top: 0, behavior: 'smooth' })
}

/* the Layers panel's rename lands on the live element too */
function rename(selector: unknown, name: unknown, elementId: unknown): boolean {
  const namedEl = styleTarget(selector)
  if (namedEl) {
    if (typeof name === 'string') namedEl.setAttribute('data-rosco-name', name)
    else if (name === null) namedEl.removeAttribute('data-rosco-name')
    /* the saved document stamps the element's id with its name; the live
       one follows, and a rolled-back stamp (null) comes off again */
    if (typeof elementId === 'string' && !namedEl.hasAttribute('data-rosco-id'))
      namedEl.setAttribute('data-rosco-id', elementId)
    else if (elementId === null) namedEl.removeAttribute('data-rosco-id')
  }
  return !!namedEl
}

// Mirror the Layers eye in the live document, including during text edits.
function setVisibility(selector: unknown, hidden: unknown): boolean {
  const hideEl = styleTarget(selector)
  if (hideEl && hideEl.hasAttribute('data-rosco-hidden') !== !!hidden) {
    const hideStyle = hideEl.style
    if (hidden) {
      if (hideStyle.display) {
        const priority = hideStyle.getPropertyPriority('display')
        hideEl.setAttribute('data-rosco-display', hideStyle.display + (priority ? ' !' + priority : ''))
      }
      hideEl.setAttribute('data-rosco-hidden', 'true')
      hideStyle.setProperty('display', 'none', 'important')
      if (activeEl && hideEl.contains(activeEl)) deactivate()
    } else {
      const prior = hideEl.getAttribute('data-rosco-display')
      hideEl.removeAttribute('data-rosco-hidden')
      hideEl.removeAttribute('data-rosco-display')
      if (prior) {
        const parts = prior.split(' !')
        hideStyle.setProperty('display', parts[0]!, parts[1] || '')
      } else hideStyle.removeProperty('display')
      if (!hideEl.getAttribute('style')) hideEl.removeAttribute('style')
    }
  }
  return !!hideEl
}

/* a lock set from the Layers panel lands on the live element too: while
   editing, the parent withholds html, and the next text save serializes
   this document — the attribute has to be here or the save drops it. A
   lock over the element being typed in ends that edit. */
function setLock(selector: unknown, locked: unknown): boolean {
  const lockEl = styleTarget(selector)
  if (lockEl) {
    if (locked) {
      lockEl.setAttribute('data-rosco-locked', 'true')
      if (activeEl && lockEl.contains(activeEl)) deactivate()
    } else lockEl.removeAttribute('data-rosco-locked')
  }
  return !!lockEl
}

/* where a stored selector is now, to place comment pins */
function locate(d: Command): void {
  let found: Rect | null = null
  /* undefined, not null, until the selector resolves: the reply's box keeps its old value */
  let target: Element | null | undefined
  try {
    target = d.selector ? document.querySelector(d.selector as string) : null
    if (target) found = designRect(target)
  } catch {
    /* bad selector -> null */
  }
  const canSize = !!target && sizable(target)
  parent.postMessage(
    {
      type: 'rosco:located',
      reqId: d.reqId,
      selector: d.selector,
      rect: found,
      sizable: canSize,
      rotation: canSize ? ownRotation(target!) || 0 : 0,
      box: target && found ? renderedBox(target, found) : null,
    },
    '*',
  )
}

function readComputedBoundsSnapshot(): {
  viewport: { width: number; height: number }
  horizontalOverflow: boolean
  nodes: Array<{
    nodeId: string
    tag: string
    field?: string
    rect: { x: number; y: number; width: number; height: number }
    scrollWidth: number
    clientWidth: number
    scrollHeight: number
    clientHeight: number
    horizontalOverflow: boolean
    computedStyles: {
      display: string
      position: string
      color: string
      backgroundColor: string
      fontSize: string
      fontFamily: string
      overflowX: string
      overflowY: string
    }
  }>
  issues: Array<{
    nodeId: string
    kind: 'text_overflow' | 'horizontal_scroll' | 'zero_size' | 'offscreen'
    detail: string
  }>
} {
  const docEl = document.documentElement
  const vpWidth = Math.max(docEl.clientWidth || 0, window.innerWidth || 0)
  const vpHeight = Math.max(docEl.clientHeight || 0, window.innerHeight || 0)
  const docScrollWidth = docEl.scrollWidth
  const horizontalOverflow = docScrollWidth > vpWidth + 1
  const issues: Array<{
    nodeId: string
    kind: 'text_overflow' | 'horizontal_scroll' | 'zero_size' | 'offscreen'
    detail: string
  }> = []

  if (horizontalOverflow) {
    issues.push({
      nodeId: 'document',
      kind: 'horizontal_scroll',
      detail: `Document scrollWidth (${docScrollWidth}px) exceeds viewport width (${vpWidth}px).`,
    })
  }

  const nodes: Array<{
    nodeId: string
    tag: string
    field?: string
    rect: { x: number; y: number; width: number; height: number }
    scrollWidth: number
    clientWidth: number
    scrollHeight: number
    clientHeight: number
    horizontalOverflow: boolean
    computedStyles: {
      display: string
      position: string
      color: string
      backgroundColor: string
      fontSize: string
      fontFamily: string
      overflowX: string
      overflowY: string
    }
  }> = []

  const elements = document.querySelectorAll('[data-rosco-id]')
  for (const el of elements) {
    const nodeId = el.getAttribute('data-rosco-id') ?? ''
    if (!nodeId) continue
    const tag = el.tagName.toLowerCase()
    const field = el.getAttribute('data-field') ?? undefined
    const r = el.getBoundingClientRect()
    const rect = {
      x: Math.round(r.x * 100) / 100,
      y: Math.round(r.y * 100) / 100,
      width: Math.round(r.width * 100) / 100,
      height: Math.round(r.height * 100) / 100,
    }
    const cs = getComputedStyle(el)
    const scrollWidth = el.scrollWidth
    const clientWidth = el.clientWidth
    const scrollHeight = el.scrollHeight
    const clientHeight = el.clientHeight
    const nodeOverflowX = clientWidth > 0 && scrollWidth > clientWidth + 1

    nodes.push({
      nodeId,
      tag,
      ...(field ? { field } : {}),
      rect,
      scrollWidth,
      clientWidth,
      scrollHeight,
      clientHeight,
      horizontalOverflow: nodeOverflowX,
      computedStyles: {
        display: cs.display,
        position: cs.position,
        color: cs.color,
        backgroundColor: cs.backgroundColor,
        fontSize: cs.fontSize,
        fontFamily: cs.fontFamily,
        overflowX: cs.overflowX,
        overflowY: cs.overflowY,
      },
    })

    if ((r.width <= 0 || r.height <= 0) && cs.display !== 'none' && tag !== 'br' && tag !== 'wbr') {
      issues.push({
        nodeId,
        kind: 'zero_size',
        detail: `<${tag}> rendered with ${rect.width}x${rect.height} bounding box.`,
      })
      continue
    }

    if (r.right <= 0 || r.bottom <= 0 || r.left >= vpWidth) {
      issues.push({
        nodeId,
        kind: 'offscreen',
        detail: `<${tag}> is outside viewport bounds (${rect.x}, ${rect.y}, ${rect.width}x${rect.height} vs ${vpWidth}x${vpHeight}).`,
      })
    }

    if (nodeOverflowX) {
      issues.push({
        nodeId,
        kind: 'text_overflow',
        detail: `<${tag}> horizontal content (${scrollWidth}px) overflows clientWidth (${clientWidth}px).`,
      })
    } else if (
      clientHeight > 0 &&
      (cs.overflowY === 'hidden' || cs.overflowY === 'clip') &&
      scrollHeight > clientHeight + 1
    ) {
      issues.push({
        nodeId,
        kind: 'text_overflow',
        detail: `<${tag}> vertical content (${scrollHeight}px) overflows clientHeight (${clientHeight}px).`,
      })
    }
  }

  return {
    viewport: { width: vpWidth, height: vpHeight },
    horizontalOverflow,
    nodes,
    issues,
  }
}

function answer(type: string, reqId: unknown, fields: Record<string, unknown>): void {
  parent.postMessage({ type, reqId, ...fields }, '*')
}

function handle(d: Command, ev: MessageEvent): void {
  if (d.type === 'rosco:runtime-port' && !runtimePort && ev.ports && ev.ports[0]) adoptRuntimePort(ev.ports[0])
  if (d.type === 'rosco:inspect') answer('rosco:inspect-result', d.reqId, { info: inspect(d.selector) })
  if (d.type === 'rosco:design-selection' && Array.isArray(d.targets)) {
    const targets = d.targets.filter(
      (target): target is { selector: string; styles?: StylePatch; geometry?: GeometryCommand } =>
        target && typeof target.selector === 'string',
    )
    const selectors = targets.map((target) => target.selector)
    if (d.phase === 'begin' || d.phase === 'apply') beginPanelEdit(selectors)
    const edit = panelEditFor(selectors)
    if (edit && (d.phase === 'apply' || d.phase === 'preview')) {
      for (const { selector, styles, geometry } of targets) {
        if (styles && typeof styles === 'object') applyStyle(selector, styles)
        if (geometry) editGeometry(selector, geometry)
      }
    }
    if (edit && (d.phase === 'apply' || d.phase === 'commit' || d.phase === 'cancel'))
      endStyleEdit(edit.selector, d.phase === 'cancel')
    if (d.phase === 'begin' || d.phase === 'preview') return answer('rosco:design-selection-result', d.reqId, {})
    const layers = selectors.flatMap((selector) => {
      const info = !isLocked(styleTarget(selector)) && inspect(selector)
      return info ? [{ selector, info }] : []
    })
    answer('rosco:design-selection-result', d.reqId, { layers })
  }
  if (d.type === 'rosco:root-fill') answer('rosco:root-fill-result', d.reqId, { fill: rootFill() })
  if (d.type === 'rosco:outlines') setOutlines(d.on === true)
  if (d.type === 'rosco:bleed' && typeof d.px === 'number') setBleed(d.px)
  if (d.type === 'rosco:computed' && Array.isArray(d.properties)) {
    answer('rosco:computed-result', d.reqId, {
      values: computedValues(d.selector, d.properties, d.fromTextRun === true),
    })
  }
  if (d.type === 'rosco:settle') {
    flushStyleSave()
    // Undo must receive all pending saves before this acknowledgement.
    if (runtimePort) sendToEditor({ event: 'settled', reqId: d.reqId })
  }
  if (d.type === 'rosco:style' && d.styles && typeof d.styles === 'object') {
    const applied = applyStyle(d.selector, d.styles as StylePatch, d.uniformText === true)
    answer('rosco:style-result', d.reqId, { ok: applied, info: applied ? inspect(d.selector) : null })
  }
  if (d.type === 'rosco:replace-image') {
    const replaced = replaceImage(d.selector, d.image, d.url)
    answer('rosco:replace-image-result', d.reqId, { ok: replaced, info: replaced ? inspect(d.selector) : null })
  }
  if (d.type === 'rosco:nudge' && Array.isArray(d.selectors)) {
    answer('rosco:nudge-result', d.reqId, { ok: nudge(d.selectors, d.dx, d.dy) })
  }
  if (d.type === 'rosco:geometry') {
    const changed = editGeometry(d.selector, d.edit)
    answer('rosco:geometry-result', d.reqId, { ok: changed, info: changed ? inspect(d.selector) : null })
  }
  if (d.type === 'rosco:style-gesture') {
    const changed =
      d.phase === 'begin'
        ? beginStyleEdit(d.selector, d.followers)
        : d.phase === 'commit' || d.phase === 'cancel'
          ? endStyleEdit(d.selector, d.phase === 'cancel')
          : false
    answer('rosco:style-gesture-result', d.reqId, { info: changed ? inspect(d.selector) : null })
  }
  /* A document built from one of our own edits (a hosted font's link added
     to it on save) left before any edit made since: one whose save is still
     waiting, or one already sent. Rendering it would put those edits back as
     they were, and the waiting save would then send the older document. It
     is dropped; the newer edit's save comes back the same way, built from
     that one. */
  const outdated = typeof d.basis === 'number' && (d.basis !== editsSent || styleSavePending())
  if (d.type === 'rosco:html' && typeof d.html === 'string' && !editing && outdated) {
    if (d.reqId) parent.postMessage({ type: 'rosco:html-result', reqId: d.reqId, outdated: true }, '*')
  } else if (d.type === 'rosco:html' && typeof d.html === 'string' && !editing) {
    render(d.html)
    notifyFrameUpdated()
    protoHtmlChanged()
    if (d.reqId) parent.postMessage({ type: 'rosco:html-result', reqId: d.reqId }, '*')
  }
  if (d.type === 'rosco:text-format' && Array.isArray(d.selectors)) {
    answer('rosco:text-format-result', d.reqId, { selectors: formatLayers(d.selectors, d.command) })
  } else if (d.type === 'rosco:text-format') formatText(d.command)
  if (d.type === 'rosco:anchor' && typeof d.id === 'string') scrollToAnchor(d.id)
  /* a wheel over a cover the editor lays on the frame (the prototype
     player's comment mode): the document scrolls as if it had the wheel */
  if (d.type === 'rosco:scroll-by' && typeof d.dx === 'number' && typeof d.dy === 'number') {
    const scroller = document.scrollingElement || document.documentElement
    scroller.scrollBy(d.dx, d.dy)
    parent.postMessage({ type: 'rosco:scroll-by-result', reqId: d.reqId }, '*')
  }
  if (d.type === 'rosco:cursor') setCanvasCursor(d.cursor)
  if (d.type === 'rosco:edit') {
    setEdit(!!d.on)
    if (d.on && typeof d.x === 'number' && typeof d.y === 'number') {
      const dblEl = candidate(document.elementFromPoint(viewX(d.x), viewX(d.y)))
      if (dblEl) {
        activate(dblEl, d.x, d.y, true)
        /* the Text tool's click puts the caret where it landed; a double-click selects the whole text */
        if (d.caret) placeCaret(d.x, d.y)
        else selectAllIn(dblEl)
      }
    }
  }
  if (d.type === 'rosco:rename') answer('rosco:rename-result', d.reqId, { ok: rename(d.selector, d.name, d.elementId) })
  if (d.type === 'rosco:visibility')
    answer('rosco:visibility-result', d.reqId, { ok: setVisibility(d.selector, d.hidden) })
  if (d.type === 'rosco:lock') answer('rosco:lock-result', d.reqId, { ok: setLock(d.selector, d.locked) })
  if (d.type === 'rosco:probe') {
    answer('rosco:probe-result', d.reqId, { hit: probe(d.x, d.y, d.grouped === true, d.selected) })
  }
  if (d.type === 'rosco:link-hit') answer('rosco:link-hit-result', d.reqId, { href: linkHrefAt(d.x, d.y) })
  if (d.type === 'rosco:enter-group') {
    /* a double-click: the layer one level into a picked group, or null
       when the point is on no picked group (the double-click edits instead) */
    const shallow = probeTarget(d.x, d.y, true, d.selected, false)
    const inner = probeTarget(d.x, d.y, true, d.selected, true)
    answer('rosco:enter-group-result', d.reqId, { hit: inner && inner !== shallow ? hitInfo(inner) : null })
  }
  if (d.type === 'rosco:context-hit')
    answer('rosco:context-hit-result', d.reqId, { hit: contextHit(d.x, d.y, d.selected) })
  if (d.type === 'rosco:drawing-hit') {
    answer('rosco:drawing-hit-result', d.reqId, { hit: drawingHit(d.x, d.y, d.standalone, d.selected) })
  }
  if (d.type === 'rosco:move-hit') answer('rosco:move-hit-result', d.reqId, { hit: moveHit(d.x, d.y, d.selected) })
  if (d.type === 'rosco:placement-origin') {
    // where the body's absolute layers are placed from, for new drawings
    answer('rosco:placement-origin-result', d.reqId, { origin: placementOrigin(document.body) })
  }
  if (d.type === 'rosco:layer-placement') {
    answer('rosco:layer-placement-result', d.reqId, { styles: layerPlacement(d.selector, d.target) })
  }
  if (d.type === 'rosco:move-target') {
    answer('rosco:move-target-result', d.reqId, { result: moveTarget(d.selector, d.x, d.y, d.at) })
  }
  if (d.type === 'rosco:path') answer('rosco:path-result', d.reqId, { hit: pathInfo(d) })
  if (d.type === 'rosco:path-editing') {
    setPathEditing((d.selector || null) as string | null)
    parent.postMessage({ type: 'rosco:path-editing-result', reqId: d.reqId }, '*')
  }
  if (d.type === 'rosco:image-crop-target') {
    const query: ImageCropQuery =
      typeof d.selector === 'string' && d.selector ? { selector: d.selector } : { x: d.x, y: d.y }
    answer('rosco:image-crop-target-result', d.reqId, { hit: imageCropTarget(query) })
  }
  if (d.type === 'rosco:crop-editing') {
    setCropEditing((d.selector || null) as string | null, d.kind === 'background' ? 'background' : 'img')
    answer('rosco:crop-editing-result', d.reqId, {})
  }
  if (d.type === 'rosco:drawing-moving') {
    setMovingDrawing((d.selector || null) as string | null)
    parent.postMessage({ type: 'rosco:drawing-moving-result', reqId: d.reqId }, '*')
  }
  if (d.type === 'rosco:hover')
    answer('rosco:hover-result', d.reqId, { hit: d.text ? textHoverProbe(d.x, d.y) : hoverProbe(d.x, d.y, d.selected) })
  if (d.type === 'rosco:measure') {
    answer('rosco:measure-result', d.reqId, { measure: measure(d.selector, d.x, d.y, d.selected) })
  }
  if (d.type === 'rosco:select') answer('rosco:select-result', d.reqId, { hit: describe(d.selector) })
  if (d.type === 'rosco:snapshot') {
    /* the document as it stands, script-made elements included, for an
       export of what the person sees */
    const reply = (html: string | null): void => {
      parent.postMessage({ type: 'rosco:snapshot-result', reqId: d.reqId, html }, '*')
    }
    try {
      exportSnapshot().then(reply, () => {
        reply(null)
      })
    } catch {
      reply(null)
    }
  }
  if (d.type === 'rosco:locate') locate(d)
  if (d.type === 'rosco:computed-bounds') {
    answer('rosco:computed-bounds-result', d.reqId, { bounds: readComputedBoundsSnapshot() })
  }
}

export function installCommands(): void {
  window.addEventListener(
    'message',
    (ev) => {
      /* only the parent drives this document — a script inside the frame must
         not be able to pose as the panel and push edits into the save path */
      if (!isTrusted(ev) || apply(readMessageSource, ev, []) !== editorWindow) return
      const data = apply(readMessageData, ev, []) as object | null
      if (!data || !hasOwn(data, 'type')) return
      // A design can run during render. Keep the command independent of the live event.
      handle({ ...data } as Command, ev)
    },
    true, // consume editor commands before any design listener can modify them
  )
}
