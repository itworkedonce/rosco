import { nanoid } from 'nanoid'
import * as parse5 from 'parse5'
import type { DefaultTreeAdapterTypes } from 'parse5'
import { isElementNode, isTextNode } from '../packages/design-engine/src/sync.ts'
import { expandFlatComponents } from '../packages/design-engine/src/renderer.ts'
import {
  BIND_ATTR,
  COMPONENT_ATTR,
  CSS_ATTR,
  DETACHED_ATTR,
  INSTANCE_ATTR,
  OVERRIDES_ATTR,
  PART_ATTR,
  PROPS_ATTR,
  REV_ATTR,
  SLOT_ATTR,
  SLOT_SUGGEST_ATTR,
  componentSignature,
  parseBindings,
  parseStyle,
  serializeStyle,
  toPropName,
  wireComponent,
  type ComponentDef,
  type ComponentProp,
  type ComponentSlot,
  type PartOverride,
  type WireComponentDef,
} from '../shared/components.ts'
import type { Frame } from '../shared/types.ts'

const META_PREFIX = 'doop:component:'

interface ComponentFileMeta {
  id?: string
  name?: string
  description?: string
  rev?: number
  mainFrameId?: string | null
  status?: 'active' | 'deleted'
  deletedAt?: number
  deletedBy?: string
  createdAt?: number
  updatedAt?: number
  updatedBy?: string
  props?: ComponentProp[]
}

export interface ComponentInfoOut {
  id: string
  name: string
  signature: string
  description?: string
  usage: string
  instances: number
  main_missing?: boolean
  rev: number
  usage_by_frame: { id: string; name: string; instances: number; approved: boolean }[]
}

export interface InstanceChangePayload {
  instanceId: string
  props?: Record<string, string>
  overrides?: Record<string, PartOverride>
  reset?: boolean | string[]
  detach?: boolean
}

function getAttr(el: DefaultTreeAdapterTypes.Element, name: string): string | null {
  const lower = name.toLowerCase()
  return el.attrs.find((a) => a.name.toLowerCase() === lower)?.value ?? null
}

function setAttr(el: DefaultTreeAdapterTypes.Element, name: string, value: string): void {
  const lower = name.toLowerCase()
  const found = el.attrs.find((a) => a.name.toLowerCase() === lower)
  if (found) found.value = value
  else el.attrs.push({ name, value })
}

function removeAttr(el: DefaultTreeAdapterTypes.Element, name: string): void {
  const lower = name.toLowerCase()
  el.attrs = el.attrs.filter((a) => a.name.toLowerCase() !== lower)
}

function isCommentNode(node: DefaultTreeAdapterTypes.Node): node is DefaultTreeAdapterTypes.CommentNode {
  return node.nodeName === '#comment'
}

function walkElements(
  root: DefaultTreeAdapterTypes.ParentNode,
  visit: (el: DefaultTreeAdapterTypes.Element) => void,
): void {
  for (const child of root.childNodes) {
    if (!isElementNode(child)) continue
    visit(child)
    walkElements(child, visit)
  }
}

function findBody(doc: DefaultTreeAdapterTypes.Document): DefaultTreeAdapterTypes.Element | null {
  for (const child of doc.childNodes) {
    if (!isElementNode(child)) continue
    if (child.tagName.toLowerCase() === 'body') return child
    if (child.tagName.toLowerCase() === 'html') {
      for (const inner of child.childNodes) {
        if (isElementNode(inner) && inner.tagName.toLowerCase() === 'body') return inner
      }
    }
  }
  return null
}

function findOrCreateHead(doc: DefaultTreeAdapterTypes.Document): DefaultTreeAdapterTypes.Element {
  let html = doc.childNodes.find(
    (n): n is DefaultTreeAdapterTypes.Element => isElementNode(n) && n.tagName.toLowerCase() === 'html',
  )
  if (!html) {
    html = {
      nodeName: 'html',
      tagName: 'html',
      attrs: [],
      namespaceURI: parse5.html.NS.HTML,
      parentNode: doc,
      childNodes: [],
    }
    doc.childNodes.push(html)
  }
  let head = html.childNodes.find(
    (n): n is DefaultTreeAdapterTypes.Element => isElementNode(n) && n.tagName.toLowerCase() === 'head',
  )
  if (!head) {
    head = {
      nodeName: 'head',
      tagName: 'head',
      attrs: [],
      namespaceURI: parse5.html.NS.HTML,
      parentNode: html,
      childNodes: [],
    }
    html.childNodes.unshift(head)
  }
  return head
}

function assertNoShadowDom(html: string): void {
  if (/shadowrootmode\b/i.test(html)) {
    throw new Error('Shadow DOM (shadowrootmode) is forbidden; use flat HTML5 <slot> and CSS @scope.')
  }
}

export function slugifyComponentName(name: string, existingSlugs?: ReadonlySet<string>): string {
  const base =
    name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'component'
  const candidateBase = base.includes('-') ? base : `ds-${base}`
  if (!existingSlugs || !existingSlugs.has(candidateBase)) return candidateBase
  let i = 2
  while (existingSlugs.has(`${candidateBase}-${i}`)) i += 1
  return `${candidateBase}-${i}`
}

function titleCaseSlug(slug: string): string {
  return slug
    .split(/[-_]+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ')
}

function extractPropsAndSlots(
  root: DefaultTreeAdapterTypes.ParentNode,
  metaProps?: ComponentProp[],
): { props: ComponentProp[]; slots: ComponentSlot[] } {
  const propsByName = new Map<string, ComponentProp>()
  if (metaProps) {
    for (const p of metaProps) propsByName.set(p.name, p)
  }
  const slotsByName = new Map<string, ComponentSlot>()

  walkElements(root, (el) => {
    const bindRaw = getAttr(el, BIND_ATTR)
    if (bindRaw) {
      for (const binding of parseBindings(bindRaw, el.tagName)) {
        if (!propsByName.has(binding.prop)) {
          const type: ComponentProp['type'] =
            el.tagName.toLowerCase() === 'img'
              ? 'image'
              : el.tagName.toLowerCase() === 'a' && binding.target === 'href'
                ? 'link'
                : 'text'
          propsByName.set(binding.prop, { name: binding.prop, type })
        }
      }
    }
    const slotNameAttr = getAttr(el, SLOT_ATTR)
    if (slotNameAttr) {
      const suggested = (getAttr(el, SLOT_SUGGEST_ATTR) ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
      slotsByName.set(slotNameAttr, { name: slotNameAttr, suggested })
    } else if (el.tagName.toLowerCase() === 'slot') {
      const sName = getAttr(el, 'name') || 'default'
      if (!slotsByName.has(sName)) slotsByName.set(sName, { name: sName, suggested: [] })
    }
  })

  return {
    props: [...propsByName.values()],
    slots: [...slotsByName.values()],
  }
}

export function parseComponentFile(slug: string, rawHtml: string, frames: readonly Frame[] = []): ComponentDef {
  const id = slug.toLowerCase()
  const fragment = parse5.parseFragment(rawHtml)
  let meta: ComponentFileMeta = {}
  const styles: string[] = []
  const keptNodes: DefaultTreeAdapterTypes.ChildNode[] = []

  for (const node of fragment.childNodes) {
    if (isCommentNode(node)) {
      const trimmed = node.data.trim()
      if (trimmed.startsWith(META_PREFIX)) {
        try {
          meta = JSON.parse(trimmed.slice(META_PREFIX.length).trim()) as ComponentFileMeta
        } catch {
          /* ignore malformed comment meta */
        }
        continue
      }
    }
    if (isElementNode(node)) {
      const tag = node.tagName.toLowerCase()
      if (tag === 'style') {
        let css = ''
        for (const c of node.childNodes) {
          if (isTextNode(c)) css += c.value
        }
        if (css.trim()) styles.push(css.trim())
        continue
      }
      if (tag === 'template' && getAttr(node, 'shadowrootmode') !== null) {
        continue
      }
    }
    keptNodes.push(node)
  }

  const tplFrag: DefaultTreeAdapterTypes.DocumentFragment = {
    nodeName: '#document-fragment',
    childNodes: keptNodes,
  }
  const template = parse5.serialize(tplFrag).trim()
  const rawCss = styles.join('\n\n')
  const { props, slots } = extractPropsAndSlots(tplFrag, meta.props)

  const mainFrame =
    meta.mainFrameId !== undefined
      ? meta.mainFrameId
      : (frames.find((f) => f.html.includes(`${COMPONENT_ATTR}="${id}"`))?.id ?? null)

  const now = Date.now()
  return {
    id,
    name: meta.name?.trim() || titleCaseSlug(id),
    description: meta.description ?? '',
    template,
    css: rawCss,
    rawCss,
    head: [],
    props,
    slots,
    rev: typeof meta.rev === 'number' && meta.rev >= 1 ? meta.rev : 1,
    mainFrameId: mainFrame,
    history: [],
    ...(meta.status === 'deleted' ? { status: 'deleted' } : {}),
    ...(meta.deletedAt ? { deletedAt: meta.deletedAt } : {}),
    ...(meta.deletedBy ? { deletedBy: meta.deletedBy } : {}),
    createdAt: meta.createdAt ?? now,
    updatedAt: meta.updatedAt ?? now,
    updatedBy: meta.updatedBy ?? 'Local Designer',
  }
}

export function serializeComponentFile(def: ComponentDef): string {
  assertNoShadowDom(def.template)
  assertNoShadowDom(def.rawCss)
  const meta: ComponentFileMeta = {
    id: def.id,
    name: def.name,
    ...(def.description ? { description: def.description } : {}),
    rev: def.rev,
    mainFrameId: def.mainFrameId,
    ...(def.status === 'deleted' ? { status: 'deleted' } : {}),
    ...(def.deletedAt ? { deletedAt: def.deletedAt } : {}),
    ...(def.deletedBy ? { deletedBy: def.deletedBy } : {}),
    createdAt: def.createdAt,
    updatedAt: def.updatedAt,
    updatedBy: def.updatedBy,
    ...(def.props.length > 0 ? { props: def.props } : {}),
  }
  const parts: string[] = []
  if (def.rawCss.trim()) {
    parts.push(`<style>\n${def.rawCss.trim()}\n</style>`)
  }
  if (def.template.trim()) {
    parts.push(def.template.trim())
  }
  parts.push(`<!-- ${META_PREFIX}${JSON.stringify(meta)} -->`)
  return parts.join('\n') + '\n'
}

export function buildComponentInfos(defs: readonly ComponentDef[], frames: readonly Frame[]): ComponentInfoOut[] {
  return defs
    .filter((d) => d.status !== 'deleted')
    .map((def) => {
      const usageByFrame: ComponentInfoOut['usage_by_frame'] = []
      let totalInstances = 0
      for (const frame of frames) {
        const count = Math.max(0, frame.html.split(`${INSTANCE_ATTR}="${def.id}"`).length - 1)
        if (count > 0) {
          totalInstances += count
          usageByFrame.push({
            id: frame.id,
            name: frame.name,
            instances: count,
            approved: frame.approval?.status === 'ready_for_dev',
          })
        }
      }
      const mainMissing = def.mainFrameId ? !frames.some((f) => f.id === def.mainFrameId) : true
      return {
        id: def.id,
        name: def.name,
        signature: componentSignature(def),
        ...(def.description ? { description: def.description } : {}),
        usage: `<${def.id}></${def.id}>`,
        instances: totalInstances,
        ...(mainMissing ? { main_missing: true } : {}),
        rev: def.rev,
        usage_by_frame: usageByFrame,
      }
    })
}

export function renderComponentPreviewHtml(
  def: ComponentDef,
  tokensCss: string,
  componentsMap: ReadonlyMap<string, string>,
): { html: string; width: number; height: number; variants: number } {
  const sampleHtml = def.template.replace(
    /<slot(?:\s+name=["']([^"']+)["'])?\s*(?:\/>|>\s*<\/slot>)/gi,
    (_m, name?: string) => `<span style="opacity:0.65;font-size:12px">${name ? `[${name}]` : 'Slot content'}</span>`,
  )
  const docHtml = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<style>${tokensCss}</style>
${def.rawCss.trim() ? `<style>${def.rawCss.trim()}</style>` : ''}
<style>
  * { box-sizing: border-box; }
  body { margin: 0; padding: 16px; min-height: 100vh; display: grid; place-items: center; background: transparent; font-family: system-ui, sans-serif; }
</style>
</head>
<body>${sampleHtml}</body>
</html>`
  const doc = parse5.parse(docHtml)
  expandFlatComponents(doc, componentsMap)
  return {
    html: parse5.serialize(doc),
    width: 320,
    height: 180,
    variants: 1,
  }
}

export function resolveElementInDoc(
  doc: DefaultTreeAdapterTypes.Document,
  selector: string,
): DefaultTreeAdapterTypes.Element | null {
  const clean = selector.trim()
  if (!clean) return null

  if (clean.startsWith('doop:')) {
    const id = clean.slice(5)
    let hit: DefaultTreeAdapterTypes.Element | null = null
    walkElements(doc, (el) => {
      if (!hit && getAttr(el, 'data-doop-id') === id) hit = el
    })
    return hit
  }

  const doopIdMatch = /^\[data-doop-id=["']?([^"'\]]+)["']?\]$/i.exec(clean)
  if (doopIdMatch?.[1]) {
    const targetId = doopIdMatch[1]
    let hit: DefaultTreeAdapterTypes.Element | null = null
    walkElements(doc, (el) => {
      if (!hit && getAttr(el, 'data-doop-id') === targetId) hit = el
    })
    return hit
  }

  if (clean === 'body') return findBody(doc)

  const segments = clean
    .split('>')
    .map((s) => s.trim())
    .filter(Boolean)
  if (segments.length === 0) return null

  let candidates: DefaultTreeAdapterTypes.ParentNode[] = [doc]
  const first = segments[0]!
  let startIdx = 0
  if (first.startsWith('#')) {
    const targetId = first.slice(1).replace(/\\(.)/g, '$1')
    let anchor: DefaultTreeAdapterTypes.Element | null = null
    walkElements(doc, (el) => {
      if (!anchor && getAttr(el, 'id') === targetId) anchor = el
    })
    if (!anchor) return null
    candidates = [anchor]
    startIdx = 1
  } else if (first.startsWith('body')) {
    const body = findBody(doc)
    if (!body) return null
    candidates = [body]
    startIdx = 1
  } else {
    const body = findBody(doc)
    if (body) candidates = [body]
  }

  for (let i = startIdx; i < segments.length; i++) {
    const seg = segments[i]!
    const nthMatch = /^([a-z0-9-]+):nth-of-type\((\d+)\)$/i.exec(seg)
    const nextCandidates: DefaultTreeAdapterTypes.Element[] = []
    for (const parent of candidates) {
      if (nthMatch) {
        const tag = nthMatch[1]!.toLowerCase()
        const targetNth = Number(nthMatch[2])
        let count = 0
        for (const child of parent.childNodes) {
          if (isElementNode(child) && child.tagName.toLowerCase() === tag) {
            count += 1
            if (count === targetNth) {
              nextCandidates.push(child)
              break
            }
          }
        }
      } else {
        const tag = seg.toLowerCase()
        for (const child of parent.childNodes) {
          if (isElementNode(child) && child.tagName.toLowerCase() === tag) {
            nextCandidates.push(child)
          }
        }
      }
    }
    candidates = nextCandidates
    if (candidates.length === 0) return null
  }

  const found = candidates[0]
  return found && isElementNode(found) ? found : null
}

function collectFrameStyles(doc: DefaultTreeAdapterTypes.Document): string {
  const cssParts: string[] = []
  walkElements(doc, (el) => {
    if (el.tagName.toLowerCase() !== 'style') return
    if (getAttr(el, CSS_ATTR) !== null) return
    let txt = ''
    for (const c of el.childNodes) {
      if (isTextNode(c)) txt += c.value
    }
    if (txt.trim()) cssParts.push(txt.trim())
  })
  return cssParts.join('\n\n')
}

export function extractComponentFromFrameHtml(params: {
  name: string
  slug: string
  frameHtml: string
  selector: string
  description?: string
  frameId: string
}): { def: ComponentDef; fileHtml: string; updatedFrameHtml: string } {
  assertNoShadowDom(params.frameHtml)
  const doc = parse5.parse(params.frameHtml)
  const el = resolveElementInDoc(doc, params.selector)
  if (!el) {
    throw new Error(`Element "${params.selector}" not found in frame "${params.frameId}".`)
  }

  const scopeCls = `doop-cmp-${params.slug}`
  const existingClass = getAttr(el, 'class') ?? ''
  const classes = existingClass.split(/\s+/).filter(Boolean)
  if (!classes.includes(scopeCls)) classes.push(scopeCls)
  setAttr(el, 'class', classes.join(' '))

  // Stamp data-doop-part on template children for override support
  let partCounter = 0
  setAttr(el, PART_ATTR, 'root')
  walkElements(el, (child) => {
    if (!getAttr(child, PART_ATTR)) {
      partCounter += 1
      setAttr(child, PART_ATTR, `p${partCounter}`)
    }
  })

  // Ensure template contains a <slot> if element has no explicit slot
  const cloneDoc = parse5.parseFragment(parse5.serializeOuter(el))
  const templateRoot = cloneDoc.childNodes.find((n): n is DefaultTreeAdapterTypes.Element => isElementNode(n))!
  removeAttr(templateRoot, COMPONENT_ATTR)
  removeAttr(templateRoot, INSTANCE_ATTR)
  removeAttr(templateRoot, 'data-doop-id')
  let hasSlot = false
  walkElements(templateRoot, (child) => {
    if (child.tagName.toLowerCase() === 'slot' || getAttr(child, SLOT_ATTR) !== null) hasSlot = true
    removeAttr(child, 'data-doop-id')
  })
  if (!hasSlot && templateRoot.childNodes.length === 0) {
    const slotEl: DefaultTreeAdapterTypes.Element = {
      nodeName: 'slot',
      tagName: 'slot',
      attrs: [],
      namespaceURI: parse5.html.NS.HTML,
      parentNode: templateRoot,
      childNodes: [],
    }
    templateRoot.childNodes.push(slotEl)
  }

  const templateHtml = parse5.serializeOuter(templateRoot)
  const frameCss = collectFrameStyles(doc)
  const rawCss = frameCss
    ? `@scope (.${scopeCls}) {\n  :scope { display: flex; }\n}\n`
    : `@scope (.${scopeCls}) {\n  :scope { display: block; }\n}\n`

  // Mark the source element in the frame as the component's main
  setAttr(el, COMPONENT_ATTR, params.slug)
  const now = Date.now()
  const { props, slots } = extractPropsAndSlots(cloneDoc)
  const def: ComponentDef = {
    id: params.slug,
    name: params.name.trim() || titleCaseSlug(params.slug),
    description: params.description?.trim() ?? '',
    template: templateHtml,
    css: rawCss,
    rawCss,
    head: [],
    props,
    slots,
    rev: 1,
    mainFrameId: params.frameId,
    history: [],
    createdAt: now,
    updatedAt: now,
    updatedBy: 'Local Designer',
  }

  return {
    def,
    fileHtml: serializeComponentFile(def),
    updatedFrameHtml: parse5.serialize(doc),
  }
}

function applyPropsToExpandedRoot(
  root: DefaultTreeAdapterTypes.Element,
  props: Readonly<Record<string, string>>,
): void {
  const applyOnEl = (el: DefaultTreeAdapterTypes.Element) => {
    const bindRaw = getAttr(el, BIND_ATTR)
    if (!bindRaw) return
    for (const binding of parseBindings(bindRaw, el.tagName)) {
      if (!(binding.prop in props)) continue
      const val = props[binding.prop]!
      if (binding.target === null) {
        el.childNodes = [{ nodeName: '#text', value: val, parentNode: el }]
      } else if (binding.target.startsWith('style.')) {
        const propName = binding.target.slice(6)
        const styles = parseStyle(getAttr(el, 'style') ?? undefined)
        styles.set(propName, val)
        setAttr(el, 'style', serializeStyle(styles))
      } else if (binding.target.startsWith('--')) {
        const styles = parseStyle(getAttr(el, 'style') ?? undefined)
        styles.set(binding.target, val)
        setAttr(el, 'style', serializeStyle(styles))
      } else {
        setAttr(el, binding.target, val)
      }
    }
  }
  applyOnEl(root)
  walkElements(root, applyOnEl)
}

export function buildExpandedInstanceFragment(
  def: ComponentDef,
  props: Record<string, string> = {},
  instanceId = `inst-${nanoid(6)}`,
): { rootEl: DefaultTreeAdapterTypes.Element; instanceId: string } {
  const frag = parse5.parseFragment(def.template || `<div class="doop-cmp-${def.id}"><slot></slot></div>`)
  const rootEl = frag.childNodes.find((n): n is DefaultTreeAdapterTypes.Element => isElementNode(n))
  if (!rootEl) {
    throw new Error(`Component "${def.id}" has an empty template.`)
  }
  setAttr(rootEl, INSTANCE_ATTR, def.id)
  setAttr(rootEl, 'data-doop-id', instanceId)
  setAttr(rootEl, REV_ATTR, String(def.rev))
  if (Object.keys(props).length > 0) {
    setAttr(rootEl, PROPS_ATTR, JSON.stringify(props))
  }
  applyPropsToExpandedRoot(rootEl, props)
  return { rootEl, instanceId }
}

function ensureComponentHeadStyle(doc: DefaultTreeAdapterTypes.Document, def: ComponentDef): void {
  if (!def.rawCss.trim()) return
  const head = findOrCreateHead(doc)
  const existing = head.childNodes.find(
    (n): n is DefaultTreeAdapterTypes.Element =>
      isElementNode(n) && n.tagName.toLowerCase() === 'style' && getAttr(n, CSS_ATTR) === def.id,
  )
  if (existing) {
    existing.childNodes = [{ nodeName: '#text', value: `\n${def.rawCss.trim()}\n`, parentNode: existing }]
    return
  }
  const styleEl: DefaultTreeAdapterTypes.Element = {
    nodeName: 'style',
    tagName: 'style',
    attrs: [{ name: CSS_ATTR, value: def.id }],
    namespaceURI: parse5.html.NS.HTML,
    parentNode: head,
    childNodes: [],
  }
  styleEl.childNodes.push({ nodeName: '#text', value: `\n${def.rawCss.trim()}\n`, parentNode: styleEl })
  head.childNodes.push(styleEl)
}

export function insertComponentInstanceInHtml(params: {
  frameHtml: string
  def: ComponentDef
  targetSelector?: string
  position?: string
  props?: Record<string, string>
}): { updatedFrameHtml: string; instanceId: string } {
  const doc = parse5.parse(params.frameHtml)
  const body = findBody(doc)
  if (!body) throw new Error('Frame has no <body>.')

  const { rootEl, instanceId } = buildExpandedInstanceFragment(params.def, params.props ?? {})
  ensureComponentHeadStyle(doc, params.def)

  const target = params.targetSelector ? resolveElementInDoc(doc, params.targetSelector) : null
  if (target && target.parentNode) {
    const parent = target.parentNode
    const idx = parent.childNodes.indexOf(target)
    if (params.position === 'before' && idx !== -1) {
      rootEl.parentNode = parent
      parent.childNodes.splice(idx, 0, rootEl)
    } else if (params.position === 'inside') {
      rootEl.parentNode = target
      target.childNodes.push(rootEl)
    } else if (idx !== -1) {
      rootEl.parentNode = parent
      parent.childNodes.splice(idx + 1, 0, rootEl)
    } else {
      rootEl.parentNode = body
      body.childNodes.push(rootEl)
    }
  } else {
    rootEl.parentNode = body
    body.childNodes.push(rootEl)
  }

  return { updatedFrameHtml: parse5.serialize(doc), instanceId }
}

export function expandDoopUseTagsInHtml(
  frameHtml: string,
  defs: readonly ComponentDef[],
): { html: string; changed: boolean } {
  if (!frameHtml.includes('<doop-use')) return { html: frameHtml, changed: false }
  const doc = parse5.parse(frameHtml)
  let changed = false
  const byId = new Map(defs.map((d) => [d.id, d]))
  const toReplace: DefaultTreeAdapterTypes.Element[] = []

  walkElements(doc, (el) => {
    if (el.tagName.toLowerCase() === 'doop-use') toReplace.push(el)
  })

  for (const useEl of toReplace) {
    const compId = getAttr(useEl, 'component')?.toLowerCase()
    const def = compId ? byId.get(compId) : undefined
    if (!def || !useEl.parentNode) continue
    const props: Record<string, string> = {}
    for (const attr of useEl.attrs) {
      if (attr.name !== 'component' && attr.name !== 'id') {
        props[toPropName(attr.name)] = attr.value
      }
    }
    const { rootEl } = buildExpandedInstanceFragment(def, props)
    ensureComponentHeadStyle(doc, def)
    const idx = useEl.parentNode.childNodes.indexOf(useEl)
    if (idx !== -1) {
      rootEl.parentNode = useEl.parentNode
      useEl.parentNode.childNodes.splice(idx, 1, rootEl)
      changed = true
    }
  }

  return { html: changed ? parse5.serialize(doc) : frameHtml, changed }
}

export function changeComponentInstancesInHtml(params: {
  frameHtml: string
  defs: readonly ComponentDef[]
  changes: readonly InstanceChangePayload[]
}): { updatedFrameHtml: string; missing: string[] } {
  const doc = parse5.parse(params.frameHtml)
  const defsById = new Map(params.defs.map((d) => [d.id, d]))
  const missing: string[] = []

  for (const change of params.changes) {
    let instanceEl: DefaultTreeAdapterTypes.Element | null = null
    walkElements(doc, (el) => {
      if (!instanceEl && getAttr(el, INSTANCE_ATTR) !== null && getAttr(el, 'data-doop-id') === change.instanceId) {
        instanceEl = el
      }
    })
    if (!instanceEl) {
      missing.push(change.instanceId)
      continue
    }

    const compId = getAttr(instanceEl, INSTANCE_ATTR) ?? ''
    const def = defsById.get(compId)

    if (change.detach) {
      const rev = getAttr(instanceEl, REV_ATTR) ?? String(def?.rev ?? 1)
      removeAttr(instanceEl, INSTANCE_ATTR)
      removeAttr(instanceEl, PROPS_ATTR)
      removeAttr(instanceEl, OVERRIDES_ATTR)
      setAttr(instanceEl, DETACHED_ATTR, `${compId}.${rev}`)
      continue
    }

    if (change.reset && def) {
      const { rootEl } = buildExpandedInstanceFragment(def, {}, change.instanceId)
      const parent = (instanceEl as DefaultTreeAdapterTypes.Element).parentNode
      if (parent) {
        const idx = parent.childNodes.indexOf(instanceEl)
        if (idx !== -1) {
          rootEl.parentNode = parent
          parent.childNodes.splice(idx, 1, rootEl)
          continue
        }
      }
    }

    if (change.props) {
      let existingProps: Record<string, string> = {}
      try {
        const raw = getAttr(instanceEl, PROPS_ATTR)
        if (raw) existingProps = JSON.parse(raw) as Record<string, string>
      } catch {
        existingProps = {}
      }
      const nextProps = { ...existingProps, ...change.props }
      setAttr(instanceEl, PROPS_ATTR, JSON.stringify(nextProps))
      applyPropsToExpandedRoot(instanceEl, nextProps)
    }

    if (change.overrides) {
      let existingOverrides: Record<string, PartOverride> = {}
      try {
        const raw = getAttr(instanceEl, OVERRIDES_ATTR)
        if (raw) existingOverrides = JSON.parse(raw) as Record<string, PartOverride>
      } catch {
        existingOverrides = {}
      }
      setAttr(instanceEl, OVERRIDES_ATTR, JSON.stringify({ ...existingOverrides, ...change.overrides }))
    }
  }

  return { updatedFrameHtml: parse5.serialize(doc), missing }
}

export function wireComponentsOf(defs: readonly ComponentDef[]): WireComponentDef[] {
  return defs.map(wireComponent)
}
