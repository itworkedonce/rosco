import morphdom from 'morphdom'
import { syncCropVisibility } from './images'
import { syncPathVisibility } from './paths'
import { holdStill, releaseStill } from './sheets'
import { rebaseStyleEdits } from './styles'

/* The parent posts HTML in and the runtime morphs the live DOM to match:
   only changed elements are touched, so updates render in place with no
   white reload flash. */

function syncAttrs(from: Element, to: Element): void {
  for (let i = from.attributes.length - 1; i >= 0; i--) {
    const name = from.attributes[i]!.name
    if (name === 'data-v-ran') continue
    if (!to.hasAttribute(name)) from.removeAttribute(name)
  }
  for (const a of to.attributes) {
    if (from.getAttribute(a.name) !== a.value) from.setAttribute(a.name, a.value)
  }
}

function isPreservedScript(el: Element): boolean {
  return (
    el.nodeName === 'SCRIPT' &&
    (el.hasAttribute('data-v-boot') ||
      el.hasAttribute('data-rosco-morphdom') ||
      el.hasAttribute('data-rosco-preview-runtime'))
  )
}

function isPreservedStyle(el: Element): boolean {
  return (
    el.nodeName === 'STYLE' &&
    (el.hasAttribute('data-v-edit') ||
      el.hasAttribute('data-v-cursor') ||
      el.hasAttribute('data-v-outline') ||
      el.hasAttribute('data-v-still') ||
      el.hasAttribute('data-v-bleed') ||
      el.hasAttribute('data-rosco-tokens') ||
      el.hasAttribute('data-rosco-component'))
  )
}

function getNodeKey(node: Node): string | undefined {
  if (node.nodeType !== 1) return undefined
  const el = node as Element
  if (el.id) return `id:${el.id}`
  const roscoId = el.getAttribute('data-rosco-id')
  if (roscoId) return `rosco:${roscoId}`
  if (el.nodeName === 'LINK') {
    const href = el.getAttribute('href')
    if (href) return `link:${el.getAttribute('rel') ?? ''}:${href}`
  }
  if (el.hasAttribute('data-rosco-tokens')) return 'rosco-tokens'
  const cmp = el.getAttribute('data-rosco-component')
  if (cmp) return `rosco-cmp:${cmp}`
  if (el.hasAttribute('data-v-boot')) return 'v-boot'
  if (el.hasAttribute('data-rosco-morphdom')) return 'rosco-morphdom'
  if (el.hasAttribute('data-rosco-preview-runtime')) return 'rosco-preview-runtime'
  if (el.hasAttribute('data-v-edit')) return 'v-edit'
  if (el.hasAttribute('data-v-cursor')) return 'v-cursor'
  if (el.hasAttribute('data-v-outline')) return 'v-outline'
  if (el.hasAttribute('data-v-still')) return 'v-still'
  if (el.hasAttribute('data-v-bleed')) return 'v-bleed'
  return undefined
}

function morphOptions() {
  return {
    childrenOnly: true,
    getNodeKey,
    onBeforeNodeDiscarded(node: Node): boolean {
      if (node.nodeType !== 1) return true
      const el = node as Element
      if (isPreservedScript(el) || isPreservedStyle(el)) return false
      return true
    },
    onBeforeElUpdated(fromEl: HTMLElement, toEl: HTMLElement): boolean {
      if (isPreservedScript(fromEl)) return false
      if (fromEl.nodeName === 'STYLE' && fromEl.hasAttribute('data-v-edit')) return false
      if (fromEl.hasAttribute('data-v-active') && !toEl.hasAttribute('data-v-active')) {
        toEl.setAttribute('data-v-active', fromEl.getAttribute('data-v-active') ?? '')
      }
      if (fromEl.hasAttribute('data-v-hover') && !toEl.hasAttribute('data-v-hover')) {
        toEl.setAttribute('data-v-hover', fromEl.getAttribute('data-v-hover') ?? '')
      }
      if (fromEl.nodeName === 'SCRIPT') {
        if (
          fromEl.textContent === toEl.textContent &&
          fromEl.getAttribute('src') === toEl.getAttribute('src') &&
          fromEl.hasAttribute('data-v-ran')
        ) {
          return false
        }
        if (fromEl.textContent !== toEl.textContent) {
          fromEl.removeAttribute('data-v-ran')
        }
      }
      return true
    },
  }
}

/* cloned/imported script nodes never execute — swap in fresh ones */
function activateScripts(): void {
  for (const old of document.querySelectorAll(
    'script:not([data-v-ran]):not([data-v-boot]):not([data-rosco-morphdom]):not([data-rosco-preview-runtime])',
  )) {
    const s = document.createElement('script')
    for (const attr of old.attributes) s.setAttribute(attr.name, attr.value)
    s.textContent = old.textContent
    s.setAttribute('data-v-ran', '1')
    old.parentNode!.replaceChild(s, old)
  }
}

export function render(html: string): void {
  holdStill()
  try {
    morph(html)
  } finally {
    releaseStill()
  }
}

function morph(html: string): void {
  let doc: Document | undefined
  try {
    const scroller = document.scrollingElement || document.documentElement
    const scrollLeft = scroller.scrollLeft
    const scrollTop = scroller.scrollTop
    const rootZoom = document.documentElement.style.zoom

    doc = new DOMParser().parseFromString(html, 'text/html')
    syncAttrs(document.documentElement, doc.documentElement)
    if (rootZoom) document.documentElement.style.zoom = rootZoom
    /* the body's own attributes carry whole design systems (<body class="glaze">
       with every rule scoped under .glaze) — morphing only its children left
       those designs unstyled on the canvas */
    syncAttrs(document.body, doc.body)
    const opts = morphOptions()
    morphdom(document.head, doc.head, opts)
    morphdom(document.body, doc.body, opts)
    activateScripts()
    syncPathVisibility()
    syncCropVisibility(true)
    if (scroller.scrollLeft !== scrollLeft || scroller.scrollTop !== scrollTop) {
      scroller.scrollTo(scrollLeft, scrollTop)
    }
  } catch {
    if (doc) document.documentElement.innerHTML = doc.documentElement.innerHTML
  }
  rebaseStyleEdits()
}
