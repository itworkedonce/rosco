import type { PluginDomNode } from '../../packages/plugin-contract/plugin-contract'
import { elementPath } from './layers'

export interface ResolvedNodeMeta {
  nodeId: string
  selector: string
  idAttr?: string
  classes: string[]
  field?: string
  text?: string
  attrs: Record<string, string>
  breadcrumb: Array<{ nodeId: string; tag: string; label: string }>
}

export interface FrameDomIndex {
  nodeIdToSelector: Map<string, string>
  selectorToMeta: Map<string, ResolvedNodeMeta>
}

const SKIP_TAGS = new Set(['SCRIPT', 'STYLE'])

function nodeLabel(el: Element): string {
  const tag = el.tagName.toLowerCase()
  const name = el.getAttribute('data-rosco-name')
  if (name) return name
  if (el.id) return `${tag}#${el.id}`
  const cls = (el.getAttribute('class') ?? '').trim().split(/\s+/).filter(Boolean)[0]
  return cls ? `${tag}.${cls}` : tag
}

function directText(el: Element): string | undefined {
  let out = ''
  for (const child of el.childNodes) {
    if (child.nodeType === Node.TEXT_NODE) {
      out += child.textContent ?? ''
    }
  }
  const clean = out.replace(/\s+/g, ' ').trim()
  return clean || undefined
}

function readAttrs(el: Element): Record<string, string> {
  const attrs: Record<string, string> = {}
  for (const attr of Array.from(el.attributes)) {
    attrs[attr.name] = attr.value
  }
  return attrs
}

/**
 * Walk a frame's parsed HTML body alongside its server-computed `PluginDomNode[]`
 * so `data-rosco-id` nodeIds map deterministically 1:1 to live iframe CSS selectors
 * and ancestor breadcrumbs.
 */
export function buildFrameDomIndex(html: string, serverTree: PluginDomNode[] | undefined): FrameDomIndex {
  const nodeIdToSelector = new Map<string, string>()
  const selectorToMeta = new Map<string, ResolvedNodeMeta>()
  if (!html) return { nodeIdToSelector, selectorToMeta }

  const doc = new DOMParser().parseFromString(html, 'text/html')
  const body = doc.body
  if (!body) return { nodeIdToSelector, selectorToMeta }

  const walk = (
    parentEl: Element,
    treeNodes: PluginDomNode[] | undefined,
    ancestors: Array<{ nodeId: string; tag: string; label: string }>,
  ): void => {
    const childEls = Array.from(parentEl.children).filter((el) => !SKIP_TAGS.has(el.tagName))
    for (let i = 0; i < childEls.length; i++) {
      const el = childEls[i]!
      const treeNode = treeNodes?.[i]
      const selector = elementPath(el)
      const roscoAttr = el.getAttribute('data-rosco-id')
      const nodeId = roscoAttr || treeNode?.id || selector
      const tag = el.tagName.toLowerCase()
      const crumb = [...ancestors, { nodeId, tag, label: nodeLabel(el) }]

      nodeIdToSelector.set(nodeId, selector)
      if (roscoAttr) {
        nodeIdToSelector.set(roscoAttr, selector)
      }

      const idAttr = el.id || undefined
      const classes = (el.getAttribute('class') ?? '').trim().split(/\s+/).filter(Boolean)
      const field = el.getAttribute('data-field') ?? undefined
      const text = directText(el)
      const meta: ResolvedNodeMeta = {
        nodeId,
        selector,
        ...(idAttr ? { idAttr } : {}),
        classes,
        ...(field ? { field } : {}),
        ...(text ? { text } : {}),
        attrs: readAttrs(el),
        breadcrumb: crumb,
      }
      selectorToMeta.set(selector, meta)
      if (roscoAttr) {
        selectorToMeta.set(`[data-rosco-id="${roscoAttr}"]`, meta)
      }

      walk(el, treeNode?.children, crumb)
    }
  }

  walk(body, serverTree, [])
  return { nodeIdToSelector, selectorToMeta }
}

/**
 * Synchronous browser fallback when `/api/dom-trees` has not landed yet.
 */
export function buildFallbackDomTree(html: string): PluginDomNode[] {
  if (!html) return []
  const doc = new DOMParser().parseFromString(html, 'text/html')
  const body = doc.body
  if (!body) return []

  const walk = (parentEl: Element): PluginDomNode[] => {
    const out: PluginDomNode[] = []
    for (const el of Array.from(parentEl.children)) {
      if (SKIP_TAGS.has(el.tagName)) continue
      const id = el.getAttribute('data-rosco-id') || elementPath(el)
      const tag = el.tagName.toLowerCase()
      const nameAttr = el.getAttribute('data-rosco-name')
      const name = nameAttr || (el.id ? `#${el.id}` : undefined)
      const classes = (el.getAttribute('class') ?? '').trim().split(/\s+/).filter(Boolean)
      const field = el.getAttribute('data-field') ?? undefined
      const text = directText(el)
      const children = walk(el)
      out.push({
        id,
        tag,
        ...(name ? { name } : {}),
        ...(classes.length > 0 ? { classes } : {}),
        ...(field ? { field } : {}),
        ...(text ? { text } : {}),
        ...(children.length > 0 ? { children } : {}),
      })
    }
    return out
  }

  return walk(body)
}
