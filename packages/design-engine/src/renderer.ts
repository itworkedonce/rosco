import { createHash } from 'node:crypto'
import * as parse5 from 'parse5'
import type { DefaultTreeAdapterTypes } from 'parse5'
import {
  BIND_ATTR,
  CSS_ATTR,
  IF_ATTR,
  INSTANCE_ATTR,
  PROPS_ATTR,
  REV_ATTR,
  SLOT_ATTR,
  conditionHolds,
  parseBindings,
  parseCondition,
  parseStyle,
  serializeStyle,
  toPropName,
} from '../../../shared/components.ts'
import { FONT_BLOCK_ATTR, fontFaceRule, withFontFaces, type CustomFont } from '../../../shared/fonts.ts'
import { WEB_FONT_LINK_ATTR, WEB_FONTS_ORIGIN, webFontByFamily, withWebFontLinks } from '../../../shared/webFonts.ts'
import { isElementNode, isTextNode } from './sync.ts'

const ID_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789'
const ID_LENGTH = 6
const MAX_COMPONENT_DEPTH = 16

export interface ExpandComponentsOptions {
  /** When true, stamps `data-rosco-instance`, `data-rosco-rev`, `data-rosco-props`, and `data-rosco-id`. */
  stampInstances?: boolean
  /** Attribute used on hoisted `<style>` tags in `<head>` (defaults to `data-rosco-component`). */
  cssAttr?: string
  /** Optional revision lookup per component slug (used when `stampInstances` is true). */
  revs?: ReadonlyMap<string, number>
  /** Optional ID factory for stamped instances. */
  makeInstanceId?: () => string
}

export interface RenderPreviewOptions {
  frameId: string
  html: string
  tokensCss: string
  sessionOverrideCss?: string
  components: ReadonlyMap<string, string> | Readonly<Record<string, string>>
  googleFonts?: readonly string[]
  customFonts?: readonly CustomFont[]
  includeRuntime?: boolean
  includeLiveWs?: boolean
}

function getAttr(el: DefaultTreeAdapterTypes.Element, name: string): string | null {
  const lower = name.toLowerCase()
  const found = el.attrs.find((a) => a.name.toLowerCase() === lower)
  return found ? found.value : null
}

function setAttr(el: DefaultTreeAdapterTypes.Element, name: string, value: string): void {
  const lower = name.toLowerCase()
  const existing = el.attrs.find((a) => a.name.toLowerCase() === lower)
  if (existing) existing.value = value
  else el.attrs.push({ name, value })
}

function removeAttr(el: DefaultTreeAdapterTypes.Element, name: string): void {
  const lower = name.toLowerCase()
  el.attrs = el.attrs.filter((a) => a.name.toLowerCase() !== lower)
}

function findDirectChild(
  parent: DefaultTreeAdapterTypes.ParentNode,
  tagName: string,
): DefaultTreeAdapterTypes.Element | null {
  const target = tagName.toLowerCase()
  for (const child of parent.childNodes) {
    if (isElementNode(child) && child.tagName.toLowerCase() === target) return child
  }
  return null
}

function findBody(doc: DefaultTreeAdapterTypes.Document): DefaultTreeAdapterTypes.Element | null {
  const html = findDirectChild(doc, 'html')
  if (html) {
    const body = findDirectChild(html, 'body')
    if (body) return body
  }
  return findDirectChild(doc, 'body')
}

function findOrCreateHead(doc: DefaultTreeAdapterTypes.Document): DefaultTreeAdapterTypes.Element {
  let html = findDirectChild(doc, 'html')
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
  let head = findDirectChild(html, 'head')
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

function hashToRoscoId(input: string): string {
  const digest = createHash('sha256').update(input, 'utf8').digest()
  let out = ''
  for (let i = 0; i < ID_LENGTH; i++) {
    out += ID_ALPHABET[digest[i]! % ID_ALPHABET.length]!
  }
  return out
}

function walkBodyElements(
  root: DefaultTreeAdapterTypes.ParentNode,
  callback: (el: DefaultTreeAdapterTypes.Element, structuralPath: string) => void,
): void {
  const visitChildren = (parent: DefaultTreeAdapterTypes.ParentNode, prefix: string): void => {
    const tagCounts = new Map<string, number>()
    for (const child of parent.childNodes) {
      if (!isElementNode(child)) continue
      const tag = child.tagName.toLowerCase()
      if (tag === 'script' || tag === 'style') continue
      const idx = (tagCounts.get(tag) ?? 0) + 1
      tagCounts.set(tag, idx)
      const pathStr = `${prefix}/${tag}[${idx}]`
      callback(child, pathStr)
      visitChildren(child, pathStr)
    }
  }
  visitChildren(root, 'body')
}

function computeBodyRoscoIds(
  doc: DefaultTreeAdapterTypes.Document,
  mutate: boolean,
): Map<string, DefaultTreeAdapterTypes.Element> {
  const body = findBody(doc) ?? doc
  const authoredIds = new Set<string>()
  walkBodyElements(body, (el) => {
    const existing = getAttr(el, 'data-rosco-id')
    if (existing) authoredIds.add(existing)
  })

  const usedIds = new Set<string>(authoredIds)
  const idMap = new Map<string, DefaultTreeAdapterTypes.Element>()

  walkBodyElements(body, (el, structuralPath) => {
    const existing = getAttr(el, 'data-rosco-id')
    if (existing) {
      if (!idMap.has(existing)) idMap.set(existing, el)
      return
    }
    let attempt = 0
    let candidate = hashToRoscoId(structuralPath)
    while (usedIds.has(candidate)) {
      attempt += 1
      candidate = hashToRoscoId(`${structuralPath}#${attempt}`)
    }
    usedIds.add(candidate)
    if (mutate) setAttr(el, 'data-rosco-id', candidate)
    idMap.set(candidate, el)
  })

  return idMap
}

/** Map every element inside `<body>` (excluding `<script>`/`<style>`) to its deterministic `data-rosco-id` without mutating the AST. */
export function indexElementsByRoscoId(
  doc: DefaultTreeAdapterTypes.Document,
): Map<string, DefaultTreeAdapterTypes.Element> {
  return computeBodyRoscoIds(doc, false)
}

/** Stamp deterministic `data-rosco-id` attributes on every element inside `<body>` (excluding `<script>`/`<style>`), preserving authored IDs. */
export function stampDeterministicIds(
  doc: DefaultTreeAdapterTypes.Document,
): Map<string, DefaultTreeAdapterTypes.Element> {
  return computeBodyRoscoIds(doc, true)
}

function getComponentHtml(
  components: ReadonlyMap<string, string> | Readonly<Record<string, string>>,
  tagName: string,
): string | undefined {
  if (components instanceof Map) {
    return components.get(tagName)
  }
  const record = components as Readonly<Record<string, string>>
  return Object.prototype.hasOwnProperty.call(record, tagName) ? record[tagName] : undefined
}

const ROSCO_USE_RESERVED_ATTRS = new Set(['component', 'id', 'class', 'style', 'slot', 'overrides'])

function cloneAstNode(
  node: DefaultTreeAdapterTypes.ChildNode,
  parentNode: DefaultTreeAdapterTypes.ParentNode | null,
): DefaultTreeAdapterTypes.ChildNode {
  if (isElementNode(node)) {
    const cloned: DefaultTreeAdapterTypes.Element = {
      nodeName: node.nodeName,
      tagName: node.tagName,
      attrs: node.attrs.map((a) => ({ name: a.name, value: a.value })),
      namespaceURI: node.namespaceURI,
      parentNode,
      childNodes: [],
    }
    cloned.childNodes = node.childNodes.map((child) => cloneAstNode(child, cloned))
    return cloned
  }
  if (isTextNode(node)) {
    return { nodeName: '#text', value: node.value, parentNode }
  }
  return { ...node, parentNode } as DefaultTreeAdapterTypes.ChildNode
}

function mergeHostAttributes(
  host: DefaultTreeAdapterTypes.Element,
  root: DefaultTreeAdapterTypes.Element,
  skipAttrs?: ReadonlySet<string>,
): void {
  for (const attr of host.attrs) {
    const lower = attr.name.toLowerCase()
    if (skipAttrs?.has(lower)) continue
    if (lower === 'class') {
      const existing = getAttr(root, 'class') ?? ''
      const classes = new Set([...existing.split(/\s+/), ...attr.value.split(/\s+/)].filter(Boolean))
      if (classes.size > 0) setAttr(root, 'class', [...classes].join(' '))
    } else if (lower === 'style') {
      const existing = getAttr(root, 'style') ?? ''
      const combined = [existing.trim().replace(/;+$/, ''), attr.value.trim().replace(/;+$/, '')]
        .filter(Boolean)
        .join('; ')
      if (combined) setAttr(root, 'style', combined)
    } else {
      setAttr(root, attr.name, attr.value)
    }
  }
}

function replaceChildWithNodes(
  parent: DefaultTreeAdapterTypes.ParentNode,
  target: DefaultTreeAdapterTypes.ChildNode,
  replacement: DefaultTreeAdapterTypes.ChildNode[],
): void {
  const idx = parent.childNodes.indexOf(target)
  if (idx === -1) return
  for (const node of replacement) {
    node.parentNode = parent
  }
  parent.childNodes.splice(idx, 1, ...replacement)
}

function hasMeaningfulSlotContent(nodes: readonly DefaultTreeAdapterTypes.ChildNode[]): boolean {
  return nodes.some((n) => isElementNode(n) || (isTextNode(n) && n.value.trim() !== ''))
}

function distributeSlots(
  node: DefaultTreeAdapterTypes.ParentNode,
  namedSlots: Map<string, DefaultTreeAdapterTypes.ChildNode[]>,
  defaultNodes: DefaultTreeAdapterTypes.ChildNode[],
): void {
  for (let i = 0; i < node.childNodes.length; i++) {
    const child = node.childNodes[i]!
    if (!isElementNode(child)) continue
    if (child.tagName.toLowerCase() === 'slot') {
      const slotName = getAttr(child, 'name')
      const projected = slotName ? namedSlots.get(slotName) : defaultNodes
      const useProjected = projected && hasMeaningfulSlotContent(projected)
      const replacement = useProjected
        ? projected.map((n) => cloneAstNode(n, node))
        : child.childNodes.length > 0
          ? child.childNodes
          : []
      replaceChildWithNodes(node, child, replacement)
      i += replacement.length - 1
      continue
    }
    const roscoSlotName = getAttr(child, SLOT_ATTR)
    if (roscoSlotName) {
      const projected = roscoSlotName === 'default' ? defaultNodes : namedSlots.get(roscoSlotName)
      if (projected && hasMeaningfulSlotContent(projected)) {
        child.childNodes = projected.map((n) => cloneAstNode(n, child))
      }
    }
    distributeSlots(child, namedSlots, defaultNodes)
  }
}

function applyComponentPropsAndConditionals(
  root: DefaultTreeAdapterTypes.ParentNode,
  props: Readonly<Record<string, string>>,
): void {
  const applyOnEl = (el: DefaultTreeAdapterTypes.Element): boolean => {
    const condRaw = getAttr(el, IF_ATTR)
    if (condRaw) {
      const cond = parseCondition(condRaw)
      if (cond && !conditionHolds(cond, props[cond.prop])) {
        return false
      }
      removeAttr(el, IF_ATTR)
    }
    const bindRaw = getAttr(el, BIND_ATTR)
    if (bindRaw) {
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
    return true
  }

  const walk = (parent: DefaultTreeAdapterTypes.ParentNode): void => {
    for (let i = 0; i < parent.childNodes.length; i++) {
      const child = parent.childNodes[i]!
      if (!isElementNode(child)) continue
      if (!applyOnEl(child)) {
        parent.childNodes.splice(i, 1)
        i -= 1
        continue
      }
      walk(child)
    }
  }
  walk(root)
}

function extractStylesAndStripShadow(fragment: DefaultTreeAdapterTypes.DocumentFragment): {
  styles: string[]
  contentNodes: DefaultTreeAdapterTypes.ChildNode[]
} {
  const styles: string[] = []
  const contentNodes: DefaultTreeAdapterTypes.ChildNode[] = []

  const extractFrom = (nodes: DefaultTreeAdapterTypes.ChildNode[]): DefaultTreeAdapterTypes.ChildNode[] => {
    const kept: DefaultTreeAdapterTypes.ChildNode[] = []
    for (const node of nodes) {
      if (node.nodeName === '#comment') {
        const commentData = (node as DefaultTreeAdapterTypes.CommentNode).data.trim()
        if (commentData.startsWith('rosco:component:')) continue
      }
      if (isElementNode(node)) {
        const tag = node.tagName.toLowerCase()
        if (tag === 'style') {
          let css = ''
          for (const c of node.childNodes) {
            if (isTextNode(c)) css += c.value
          }
          if (css.trim()) styles.push(css)
          continue
        }
        if (tag === 'template' && getAttr(node, 'shadowrootmode') !== null) {
          continue
        }
        node.childNodes = extractFrom(node.childNodes)
      }
      kept.push(node)
    }
    return kept
  }

  contentNodes.push(...extractFrom(fragment.childNodes))
  return { styles, contentNodes }
}

const BARE_SCOPE_RE = /@scope\s*\{/g

/** Class stamped on an expanded root so hoisted prelude-less `@scope { ... }` rules keep targeting it. */
function componentScopeClass(tag: string): string {
  return `rosco-comp-${tag.replace(/[^a-z0-9_-]/gi, '-')}`
}

/* A prelude-less `@scope { }` scopes to the `<style>` element's parent. Hoisted
   into `<head>` it would scope to `<head>` and style nothing, so give it the
   instance root's scope class as an explicit prelude. */
function anchorBareScopes(css: string, tag: string): string {
  return css.replace(BARE_SCOPE_RE, `@scope (.${componentScopeClass(tag)}) {`)
}

/** Expand custom component tags (`<ds-card>`) and `<rosco-use component="...">` inline using flat `@scope` CSS and `<slot>` projection. */
export function expandFlatComponents(
  doc: DefaultTreeAdapterTypes.Document,
  components: ReadonlyMap<string, string> | Readonly<Record<string, string>>,
  options: ExpandComponentsOptions = {},
): boolean {
  const hoistedStyles = new Map<string, string>()
  const cssAttr = options.cssAttr ?? 'data-rosco-component'
  let expandedAny = false

  const expandParent = (parent: DefaultTreeAdapterTypes.ParentNode, depth: number): void => {
    if (depth >= MAX_COMPONENT_DEPTH) return

    for (let i = 0; i < parent.childNodes.length; i++) {
      const child = parent.childNodes[i]!
      if (!isElementNode(child)) continue

      const rawTag = child.tagName.toLowerCase()
      const isRoscoUse = rawTag === 'rosco-use'
      const compTag = isRoscoUse ? (getAttr(child, 'component')?.trim().toLowerCase() ?? '') : rawTag
      const componentHtml = compTag ? getComponentHtml(components, compTag) : undefined

      if (componentHtml !== undefined) {
        expandedAny = true
        const fragment = parse5.parseFragment(componentHtml)
        const { styles, contentNodes } = extractStylesAndStripShadow(fragment)
        const joinedCss = styles.join('\n')
        const bareScope = /@scope\s*\{/.test(joinedCss)
        if (styles.length > 0 && !hoistedStyles.has(compTag)) {
          hoistedStyles.set(compTag, bareScope ? anchorBareScopes(joinedCss, compTag) : joinedCss)
        }

        const namedSlots = new Map<string, DefaultTreeAdapterTypes.ChildNode[]>()
        const defaultNodes: DefaultTreeAdapterTypes.ChildNode[] = []
        for (const hostChild of child.childNodes) {
          if (isElementNode(hostChild)) {
            const slotAttr = getAttr(hostChild, 'slot')
            if (slotAttr) {
              removeAttr(hostChild, 'slot')
              const list = namedSlots.get(slotAttr) ?? []
              list.push(hostChild)
              namedSlots.set(slotAttr, list)
              continue
            }
          }
          defaultNodes.push(hostChild)
        }

        const props: Record<string, string> = {}
        for (const attr of child.attrs) {
          const lower = attr.name.toLowerCase()
          if (ROSCO_USE_RESERVED_ATTRS.has(lower) || lower.startsWith('data-rosco-')) continue
          props[toPropName(attr.name)] = attr.value
        }

        const rootEl = contentNodes.find((n): n is DefaultTreeAdapterTypes.Element => isElementNode(n))
        if (rootEl) {
          mergeHostAttributes(
            child,
            rootEl,
            isRoscoUse
              ? new Set([
                  'component',
                  ...Object.keys(props),
                  ...child.attrs
                    .filter(
                      (a) =>
                        !ROSCO_USE_RESERVED_ATTRS.has(a.name.toLowerCase()) &&
                        !a.name.toLowerCase().startsWith('data-rosco-'),
                    )
                    .map((a) => a.name.toLowerCase()),
                ])
              : undefined,
          )
          if (bareScope) {
            const scopeCls = componentScopeClass(compTag)
            const classes = new Set((getAttr(rootEl, 'class') ?? '').split(/\s+/).filter(Boolean))
            if (!classes.has(scopeCls)) setAttr(rootEl, 'class', [...classes, scopeCls].join(' '))
          }
          if (options.stampInstances) {
            setAttr(rootEl, INSTANCE_ATTR, compTag)
            if (options.makeInstanceId && !getAttr(rootEl, 'data-rosco-id')) {
              setAttr(rootEl, 'data-rosco-id', options.makeInstanceId())
            }
            const rev = options.revs?.get(compTag)
            if (rev !== undefined) setAttr(rootEl, REV_ATTR, String(rev))
            if (Object.keys(props).length > 0) {
              setAttr(rootEl, PROPS_ATTR, JSON.stringify(props))
            }
          }
        }

        const tempParent: DefaultTreeAdapterTypes.DocumentFragment = {
          nodeName: '#document-fragment',
          childNodes: contentNodes,
        }
        for (const n of contentNodes) n.parentNode = tempParent
        if (Object.keys(props).length > 0 || componentHtml.includes(IF_ATTR)) {
          applyComponentPropsAndConditionals(tempParent, props)
        }
        distributeSlots(tempParent, namedSlots, defaultNodes)

        const expandedNodes = tempParent.childNodes.filter(
          (n) => isElementNode(n) || (isTextNode(n) && n.value.trim() !== ''),
        )
        replaceChildWithNodes(parent, child, expandedNodes)

        for (const expanded of expandedNodes) {
          if (isElementNode(expanded)) {
            expandParent(expanded, depth + 1)
          }
        }
        i += Math.max(0, expandedNodes.length - 1)
      } else {
        expandParent(child, depth)
      }
    }
  }

  const body = findBody(doc) ?? doc
  expandParent(body, 0)

  if (hoistedStyles.size > 0) {
    const head = findOrCreateHead(doc)
    const existingByTag = new Map<string, DefaultTreeAdapterTypes.Element>()
    for (const child of head.childNodes) {
      if (isElementNode(child) && child.tagName.toLowerCase() === 'style') {
        const existingTag = getAttr(child, cssAttr) ?? getAttr(child, CSS_ATTR)
        if (existingTag) existingByTag.set(existingTag, child)
      }
    }
    for (const [tag, css] of hoistedStyles) {
      const existing = existingByTag.get(tag)
      if (existing) {
        existing.childNodes = [{ nodeName: '#text', value: `\n${css.trim()}\n`, parentNode: existing }]
        continue
      }
      const styleEl: DefaultTreeAdapterTypes.Element = {
        nodeName: 'style',
        tagName: 'style',
        attrs: [{ name: cssAttr, value: tag }],
        namespaceURI: parse5.html.NS.HTML,
        parentNode: head,
        childNodes: [],
      }
      styleEl.childNodes.push({
        nodeName: '#text',
        value: `\n${css.trim()}\n`,
        parentNode: styleEl,
      })
      head.childNodes.push(styleEl)
    }
  }

  return expandedAny
}

function createScriptEl(
  parent: DefaultTreeAdapterTypes.ParentNode,
  attrs: Array<{ name: string; value: string }>,
  inlineCode?: string,
): DefaultTreeAdapterTypes.Element {
  const el: DefaultTreeAdapterTypes.Element = {
    nodeName: 'script',
    tagName: 'script',
    attrs,
    namespaceURI: parse5.html.NS.HTML,
    parentNode: parent,
    childNodes: [],
  }
  if (inlineCode !== undefined) {
    el.childNodes.push({ nodeName: '#text', value: inlineCode, parentNode: el })
  }
  return el
}

function expandThemeSelectors(tokensCss: string): string {
  return tokensCss.replace(
    /(^|[\n}])([ \t]*(?::root)?\[data-theme\s*=\s*(['"]?)([a-z0-9-]+)\3\])(\s*\{)/gi,
    (_full, lead: string, sel: string, quote: string, name: string, open: string) => {
      const q = quote || "'"
      return `${lead}${sel}, [data-rosco-theme=${q}${name}${q}]${open}`
    },
  )
}

function injectOrReplaceTokensStyle(head: DefaultTreeAdapterTypes.Element, tokensCss: string): void {
  const expandedTokensCss = expandThemeSelectors(tokensCss)
  const makeTokenStyle = (): DefaultTreeAdapterTypes.Element => {
    const el: DefaultTreeAdapterTypes.Element = {
      nodeName: 'style',
      tagName: 'style',
      attrs: [
        { name: 'id', value: 'rosco-tokens' },
        { name: 'data-rosco-tokens', value: '' },
      ],
      namespaceURI: parse5.html.NS.HTML,
      parentNode: head,
      childNodes: [],
    }
    el.childNodes.push({
      nodeName: '#text',
      value: `\n${expandedTokensCss}\n`,
      parentNode: el,
    })
    return el
  }

  for (const child of head.childNodes) {
    if (!isElementNode(child)) continue
    if (child.tagName.toLowerCase() === 'style' && getAttr(child, 'data-rosco-tokens') !== null) {
      setAttr(child, 'id', 'rosco-tokens')
      child.childNodes = [{ nodeName: '#text', value: `\n${expandedTokensCss}\n`, parentNode: child }]
      return
    }
  }

  for (let i = 0; i < head.childNodes.length; i++) {
    const child = head.childNodes[i]!
    if (!isElementNode(child) || child.tagName.toLowerCase() !== 'link') continue
    const rel = (getAttr(child, 'rel') ?? '').toLowerCase()
    const href = getAttr(child, 'href') ?? ''
    if (rel.includes('stylesheet') && /(?:^|\/)tokens\.css(?:\?.*)?$/i.test(href)) {
      head.childNodes.splice(i + 1, 0, makeTokenStyle())
      return
    }
  }

  head.childNodes.unshift(makeTokenStyle())
}

function buildLiveWsScript(frameId: string): string {
  const safeId = JSON.stringify(frameId)
  return `
(() => {
  if (window.top !== window) return;
  const frameId = ${safeId};
  let timer = null;
  function connect() {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(proto + '//' + location.host + '/ws');
    ws.onopen = () => {
      ws.send(JSON.stringify({
        type: 'join',
        canvasId: 'default',
        clientId: 'preview-' + frameId + '-' + Math.random().toString(36).slice(2, 8),
        name: 'Preview',
        kind: 'user'
      }));
    };
    ws.onmessage = async (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      const shouldPatch = msg && ((msg.type === 'frame:updated' && msg.frame && msg.frame.id === frameId) || msg.type === 'tokens');
      if (!shouldPatch) return;
      try {
        const res = await fetch('/_preview/' + encodeURIComponent(frameId), { cache: 'no-store' });
        if (!res.ok) return;
        const nextHtml = await res.text();
        const doc = new DOMParser().parseFromString(nextHtml, 'text/html');
        if (typeof window.morphdom === 'function') {
          window.morphdom(document.head, doc.head, {
            childrenOnly: true,
            onBeforeNodeDiscarded: (node) => {
              if (node.nodeType === 1 && node.hasAttribute && (node.hasAttribute('data-v-edit') || node.hasAttribute('data-rosco-preview-runtime'))) return false;
              return true;
            }
          });
          window.morphdom(document.body, doc.body, {
            childrenOnly: true,
            onBeforeNodeDiscarded: (node) => {
              if (node.nodeType === 1 && node.hasAttribute && (node.hasAttribute('data-v-boot') || node.hasAttribute('data-rosco-morphdom') || node.hasAttribute('data-rosco-preview-runtime'))) return false;
              return true;
            },
            onBeforeElUpdated: (fromEl) => {
              if (fromEl.tagName === 'SCRIPT' && (fromEl.hasAttribute('data-v-boot') || fromEl.hasAttribute('data-rosco-morphdom') || fromEl.hasAttribute('data-rosco-preview-runtime'))) return false;
              return true;
            }
          });
        } else {
          document.head.innerHTML = doc.head.innerHTML;
          document.body.innerHTML = doc.body.innerHTML;
        }
      } catch {}
    };
    ws.onclose = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(connect, 1000);
    };
  }
  connect();
})();
`.trim()
}

function injectOrReplaceSessionOverrideStyle(head: DefaultTreeAdapterTypes.Element, sessionOverrideCss?: string): void {
  const trimmed = sessionOverrideCss?.trim() ?? ''
  for (let i = head.childNodes.length - 1; i >= 0; i--) {
    const child = head.childNodes[i]!
    if (
      isElementNode(child) &&
      child.tagName.toLowerCase() === 'style' &&
      getAttr(child, 'data-rosco-session-overrides') !== null
    ) {
      if (!trimmed) {
        head.childNodes.splice(i, 1)
        return
      }
      const wrapped = `\n@layer session-overrides {\n${trimmed}\n}\n`
      child.childNodes = [{ nodeName: '#text', value: wrapped, parentNode: child }]
      return
    }
  }
  if (!trimmed) return

  const styleEl: DefaultTreeAdapterTypes.Element = {
    nodeName: 'style',
    tagName: 'style',
    attrs: [
      { name: 'id', value: 'rosco-session-overrides' },
      { name: 'data-rosco-session-overrides', value: '' },
    ],
    namespaceURI: parse5.html.NS.HTML,
    parentNode: head,
    childNodes: [],
  }
  styleEl.childNodes.push({
    nodeName: '#text',
    value: `\n@layer session-overrides {\n${trimmed}\n}\n`,
    parentNode: styleEl,
  })

  const tokenIdx = head.childNodes.findIndex(
    (c) => isElementNode(c) && c.tagName.toLowerCase() === 'style' && getAttr(c, 'data-rosco-tokens') !== null,
  )
  if (tokenIdx !== -1) {
    head.childNodes.splice(tokenIdx + 1, 0, styleEl)
  } else {
    head.childNodes.push(styleEl)
  }
}

function buildMergedGoogleFontsUrl(families: readonly string[]): string {
  const seen = new Set<string>()
  const params: string[] = []
  for (const raw of families) {
    const clean = raw.trim()
    if (!clean) continue
    const key = clean.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    const roster = webFontByFamily(clean)
    if (roster) {
      params.push(`family=${roster.family.replace(/ /g, '+')}:${roster.axes}`)
    } else {
      params.push(`family=${encodeURIComponent(clean).replace(/%20/g, '+')}`)
    }
  }
  return `${WEB_FONTS_ORIGIN}/css2?${params.join('&')}&display=swap`
}

function injectWorkspaceWebFonts(head: DefaultTreeAdapterTypes.Element, googleFonts?: readonly string[]): void {
  if (!googleFonts || googleFonts.length === 0) return

  let existingLink: DefaultTreeAdapterTypes.Element | null = null
  const families: string[] = []
  const seen = new Set<string>()
  const addFamily = (name: string) => {
    const clean = name.trim()
    if (!clean) return
    const key = clean.toLowerCase()
    if (seen.has(key)) return
    seen.add(key)
    families.push(clean)
  }

  for (const child of head.childNodes) {
    if (isElementNode(child) && child.tagName.toLowerCase() === 'link' && getAttr(child, WEB_FONT_LINK_ATTR) !== null) {
      existingLink = child
      const href = getAttr(child, 'href') ?? ''
      for (const m of href.matchAll(/family=([^:&]+)/g)) {
        try {
          addFamily(decodeURIComponent(m[1]!.replace(/\+/g, ' ')))
        } catch {
          /* ignore invalid escape */
        }
      }
      break
    }
  }

  for (const fam of googleFonts) addFamily(fam)
  if (families.length === 0) return

  const href = buildMergedGoogleFontsUrl(families)
  if (existingLink) {
    setAttr(existingLink, 'rel', 'stylesheet')
    setAttr(existingLink, 'href', href)
    return
  }

  const linkEl: DefaultTreeAdapterTypes.Element = {
    nodeName: 'link',
    tagName: 'link',
    attrs: [
      { name: 'rel', value: 'stylesheet' },
      { name: WEB_FONT_LINK_ATTR, value: '' },
      { name: 'href', value: href },
    ],
    namespaceURI: parse5.html.NS.HTML,
    parentNode: head,
    childNodes: [],
  }
  head.childNodes.unshift(linkEl)
}

function injectWorkspaceCustomFonts(head: DefaultTreeAdapterTypes.Element, customFonts?: readonly CustomFont[]): void {
  if (!customFonts || customFonts.length === 0) return

  let styleEl: DefaultTreeAdapterTypes.Element | null = null
  let existingCss = ''
  for (const child of head.childNodes) {
    if (isElementNode(child) && child.tagName.toLowerCase() === 'style' && getAttr(child, FONT_BLOCK_ATTR) !== null) {
      styleEl = child
      for (const node of child.childNodes) {
        if (isTextNode(node)) existingCss += node.value
      }
      break
    }
  }

  const missing = customFonts.filter((font) => !existingCss.includes(font.url))
  if (missing.length === 0) return

  const rules = missing.map((font) => fontFaceRule(font)).join('\n')
  if (styleEl) {
    const nextCss = existingCss.trim() ? `${existingCss.trimEnd()}\n${rules}\n` : `\n${rules}\n`
    styleEl.childNodes = [{ nodeName: '#text', value: nextCss, parentNode: styleEl }]
    return
  }

  const newStyle: DefaultTreeAdapterTypes.Element = {
    nodeName: 'style',
    tagName: 'style',
    attrs: [{ name: FONT_BLOCK_ATTR, value: '' }],
    namespaceURI: parse5.html.NS.HTML,
    parentNode: head,
    childNodes: [],
  }
  newStyle.childNodes.push({
    nodeName: '#text',
    value: `\n${rules}\n`,
    parentNode: newStyle,
  })
  head.childNodes.unshift(newStyle)
}

export function renderPreviewDocument(options: RenderPreviewOptions): string {
  const {
    frameId,
    html,
    tokensCss,
    sessionOverrideCss,
    components,
    googleFonts,
    customFonts,
    includeRuntime = true,
    includeLiveWs = true,
  } = options
  const fontAwareHtml = withWebFontLinks(withFontFaces(html, customFonts ?? []), customFonts ?? [])
  const doc = parse5.parse(fontAwareHtml)
  const head = findOrCreateHead(doc)
  const body = findBody(doc)

  // Stamp deterministic IDs before component expansion so authored elements keep exact parity with source AST IDs.
  stampDeterministicIds(doc)
  expandFlatComponents(doc, components)
  // Stamp any newly expanded internal component wrapper elements without touching existing IDs.
  stampDeterministicIds(doc)

  injectOrReplaceTokensStyle(head, tokensCss)
  injectOrReplaceSessionOverrideStyle(head, sessionOverrideCss)
  injectWorkspaceWebFonts(head, googleFonts)
  injectWorkspaceCustomFonts(head, customFonts)

  const targetBody = body ?? head
  if (includeRuntime) {
    targetBody.childNodes.push(
      createScriptEl(targetBody, [
        { name: 'data-rosco-morphdom', value: '' },
        { name: 'src', value: '/_preview/morphdom.js' },
      ]),
    )
    targetBody.childNodes.push(
      createScriptEl(targetBody, [
        { name: 'data-v-boot', value: '' },
        { name: 'src', value: '/_preview/frame-runtime.js' },
      ]),
    )
  } else if (includeLiveWs) {
    targetBody.childNodes.push(
      createScriptEl(targetBody, [
        { name: 'data-rosco-morphdom', value: '' },
        { name: 'src', value: '/_preview/morphdom.js' },
      ]),
    )
  }

  if (includeLiveWs) {
    targetBody.childNodes.push(
      createScriptEl(targetBody, [{ name: 'data-rosco-preview-runtime', value: '' }], buildLiveWsScript(frameId)),
    )
  }

  return parse5.serialize(doc)
}

export interface RenderStandaloneOptions {
  html: string
  tokensCss: string
  sessionOverrideCss?: string
  components: ReadonlyMap<string, string> | Readonly<Record<string, string>>
  googleFonts?: readonly string[]
  customFonts?: readonly CustomFont[]
  resolveAssetDataUri?: (rawUrl: string) => string | null
}

const LOCAL_ASSET_URL_ATTRS = new Set(['src', 'poster', 'data-src'])

function rewriteCssUrls(css: string, resolveAssetDataUri: (rawUrl: string) => string | null): string {
  return css.replace(/url\(\s*(['"]?)([^)'"]+)\1\s*\)/gi, (full, quote: string, rawUrl: string) => {
    const trimmed = rawUrl.trim()
    if (!trimmed || trimmed.startsWith('data:') || trimmed.startsWith('#')) return full
    const dataUri = resolveAssetDataUri(trimmed)
    return dataUri ? `url(${quote || '"'}${dataUri}${quote || '"'})` : full
  })
}

function rewriteSrcset(value: string, resolveAssetDataUri: (rawUrl: string) => string | null): string {
  return value
    .split(',')
    .map((entry) => {
      const parts = entry.trim().split(/\s+/)
      const url = parts[0]
      if (!url) return entry
      const dataUri = resolveAssetDataUri(url)
      if (!dataUri) return entry
      parts[0] = dataUri
      return parts.join(' ')
    })
    .join(', ')
}

function stripRelativeTokensLinks(head: DefaultTreeAdapterTypes.Element): void {
  head.childNodes = head.childNodes.filter((child) => {
    if (!isElementNode(child) || child.tagName.toLowerCase() !== 'link') return true
    const rel = (getAttr(child, 'rel') ?? '').toLowerCase()
    const href = getAttr(child, 'href') ?? ''
    if (rel.includes('stylesheet') && /(?:^|\/)tokens\.css(?:\?.*)?$/i.test(href)) {
      return false
    }
    return true
  })
}

function rewriteDocumentAssets(
  root: DefaultTreeAdapterTypes.ParentNode,
  resolveAssetDataUri: (rawUrl: string) => string | null,
): void {
  for (const child of root.childNodes) {
    if (!isElementNode(child)) continue
    const tag = child.tagName.toLowerCase()
    if (tag === 'style') {
      for (const n of child.childNodes) {
        if (isTextNode(n) && n.value.includes('url(')) {
          n.value = rewriteCssUrls(n.value, resolveAssetDataUri)
        }
      }
      continue
    }
    for (const attr of child.attrs) {
      const lower = attr.name.toLowerCase()
      if (LOCAL_ASSET_URL_ATTRS.has(lower)) {
        const resolved = resolveAssetDataUri(attr.value.trim())
        if (resolved) attr.value = resolved
      } else if (lower === 'srcset') {
        attr.value = rewriteSrcset(attr.value, resolveAssetDataUri)
      } else if (lower === 'style' && attr.value.includes('url(')) {
        attr.value = rewriteCssUrls(attr.value, resolveAssetDataUri)
      }
    }
    rewriteDocumentAssets(child, resolveAssetDataUri)
  }
}

/**
 * Render a self-contained standalone HTML document for offline export:
 * expands `<rosco-use>` and custom components (including slots & `@scope` CSS),
 * removes broken `tokens.css` `<link>` tags, inlines full `tokens.css` (including
 * `/* @rosco-fonts:start *\/ ... /* @rosco-fonts:end *\/`), and resolves local assets/fonts.
 */
export function renderStandaloneDocument(options: RenderStandaloneOptions): string {
  const { html, tokensCss, sessionOverrideCss, components, googleFonts, customFonts, resolveAssetDataUri } = options
  const fontAwareHtml = withWebFontLinks(withFontFaces(html, customFonts ?? []), customFonts ?? [])
  const doc = parse5.parse(fontAwareHtml)
  const head = findOrCreateHead(doc)

  expandFlatComponents(doc, components)
  stripRelativeTokensLinks(head)
  if (tokensCss.trim()) {
    injectOrReplaceTokensStyle(head, tokensCss)
  }
  injectOrReplaceSessionOverrideStyle(head, sessionOverrideCss)
  injectWorkspaceWebFonts(head, googleFonts)
  injectWorkspaceCustomFonts(head, customFonts)

  if (resolveAssetDataUri) {
    rewriteDocumentAssets(doc, resolveAssetDataUri)
  }

  return parse5.serialize(doc)
}
