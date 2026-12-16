import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import * as parse5 from 'parse5'
import type { DefaultTreeAdapterTypes } from 'parse5'
import { Document as YamlDocument, YAMLMap, parseDocument as yamlParseDocument } from 'yaml'
import type {
  BatchPatchOperation,
  BatchPatchResult,
  DesignArtifact,
  DomPatchOp,
  DomPatchResult,
  PatchTargetVerification,
} from '../../local-contracts/src/index.ts'
import type { PluginDomNode } from '../../plugin-contract/plugin-contract.d.ts'
import { indexElementsByRoscoId } from './renderer.ts'
import {
  findSiblingHtmlFiles,
  isElementNode,
  isLeafTextElement,
  isTextNode,
  parseDataYaml,
  syncDataToHtml,
  validateDataFieldPath,
  writeDataFieldToWorkspace,
  type WriteFileFn,
} from './sync.ts'
import { newElementId } from '../../../shared/elementId.ts'
import {
  collectCssText,
  computeElementStyleHints,
  elementChildrenOf,
  findBodyElement,
  findElementByCssSelector,
  getElementAttr as getAttr,
  isFlexOrGridContainer,
  parseStyleMap,
  parseStylesheetRules,
  ruleMatchesElement,
} from './cssSelector.ts'

export { findElementByCssSelector }

const FORBIDDEN_ATTRS = new Set(['data-bind', 'data-loop', 'shadowrootmode'])
const VOID_TAGS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
])
const CLONE_ID_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789'

function normalizeCssProp(rawProp: string): string {
  const trimmed = rawProp.trim()
  if (!trimmed) return ''
  if (trimmed.startsWith('--')) return trimmed.toLowerCase()
  return trimmed.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase()
}

/** Resolve a `tag:nth-of-type(N) > ...` selector path when an element lacks `data-rosco-id`. */
function resolveElementByCssPath(
  doc: DefaultTreeAdapterTypes.Document,
  selector: string,
): DefaultTreeAdapterTypes.Element | null {
  if (selector.trim().toLowerCase() === 'body') return findBodyElement(doc)
  if (!selector.includes('>') && !selector.includes(':nth-of-type(')) return null
  const segments = selector
    .split('>')
    .map((s) => s.trim())
    .filter(Boolean)
  if (segments.length === 0) return null

  let current: DefaultTreeAdapterTypes.ParentNode | null = null
  let startIdx = 0
  const firstMatch = segments[0]!.match(/^([a-zA-Z0-9-]+)(?::nth-of-type\((\d+)\))?$/)
  if (!firstMatch?.[1]) return null
  if (firstMatch[1].toLowerCase() === 'body') {
    current = findBodyElement(doc)
    if (!current) return null
    startIdx = 1
  } else {
    current = findBodyElement(doc) ?? doc
  }

  for (let i = startIdx; i < segments.length; i++) {
    const match = segments[i]!.match(/^([a-zA-Z0-9-]+)(?::nth-of-type\((\d+)\))?$/)
    if (!match?.[1]) return null
    const tag = match[1].toLowerCase()
    const targetNth = match[2] ? Math.max(1, Number.parseInt(match[2], 10)) : 1
    let seen = 0
    let found: DefaultTreeAdapterTypes.Element | null = null
    const children: DefaultTreeAdapterTypes.ChildNode[] = current.childNodes
    for (const child of children) {
      if (!isElementNode(child) || child.tagName.toLowerCase() !== tag) continue
      seen += 1
      if (seen === targetNth) {
        found = child
        break
      }
    }
    if (!found) return null
    current = found
  }
  return isElementNode(current) ? current : null
}

function directNodeText(el: DefaultTreeAdapterTypes.Element): string | undefined {
  let out = ''
  for (const child of el.childNodes) {
    if (isTextNode(child)) out += child.value
  }
  const trimmed = out.replace(/\s+/g, ' ').trim()
  if (!trimmed) return undefined
  return trimmed.length > 80 ? trimmed.slice(0, 77) + '...' : trimmed
}

/**
 * Parse body elements from HTML and return an immutable structural node hierarchy
 * with `data-rosco-id` (if present), canonical CSS selector path, and key style hints.
 */
export function extractDomTree(html: string): PluginDomNode[] {
  const doc = parse5.parse(html)
  const idMap = indexElementsByRoscoId(doc)
  const reverseMap = new Map<DefaultTreeAdapterTypes.Element, string>()
  for (const [id, el] of idMap) {
    reverseMap.set(el, id)
  }
  const cssRules = parseStylesheetRules(collectCssText(doc))

  const body = findBodyElement(doc)
  const root: DefaultTreeAdapterTypes.ParentNode = body ?? doc
  const rootPrefix = body ? 'body' : ''

  const buildList = (parent: DefaultTreeAdapterTypes.ParentNode, prefix: string): PluginDomNode[] => {
    const nodes: PluginDomNode[] = []
    const tagCounts = new Map<string, number>()
    for (const child of parent.childNodes) {
      if (!isElementNode(child)) continue
      const tag = child.tagName.toLowerCase()
      const nth = (tagCounts.get(tag) ?? 0) + 1
      tagCounts.set(tag, nth)
      if (tag === 'script' || tag === 'style') continue
      const seg = `${tag}:nth-of-type(${nth})`
      const selector = prefix ? `${prefix} > ${seg}` : seg
      const id = reverseMap.get(child) ?? getAttr(child, 'data-rosco-id') ?? ''
      const nameAttr = getAttr(child, 'data-rosco-name')
      const idAttr = getAttr(child, 'id')
      const name = nameAttr ?? (idAttr ? `#${idAttr}` : undefined)
      const rawClass = getAttr(child, 'class') ?? ''
      const classes = rawClass.trim().split(/\s+/).filter(Boolean)
      const field = getAttr(child, 'data-field') ?? undefined
      const text = directNodeText(child)
      const styles = computeElementStyleHints(child, cssRules)
      const children = buildList(child, selector)
      nodes.push({
        id,
        tag,
        selector,
        ...(Object.keys(styles).length > 0 ? { styles } : {}),
        ...(name ? { name } : {}),
        ...(classes.length > 0 ? { classes } : {}),
        ...(field ? { field } : {}),
        ...(text ? { text } : {}),
        ...(children.length > 0 ? { children } : {}),
      })
    }
    return nodes
  }

  return buildList(root, rootPrefix)
}

function generateUniqueRoscoId(usedIds: Set<string>): string {
  while (true) {
    const bytes = randomBytes(6)
    let id = ''
    for (let i = 0; i < 6; i++) {
      id += CLONE_ID_ALPHABET[bytes[i]! % CLONE_ID_ALPHABET.length]!
    }
    if (!usedIds.has(id)) {
      usedIds.add(id)
      return id
    }
  }
}

function cloneAstSubtreeWithFreshIds(
  source: DefaultTreeAdapterTypes.Element,
  parentNode: DefaultTreeAdapterTypes.ParentNode | null,
  usedIds: Set<string>,
): DefaultTreeAdapterTypes.Element {
  const cloned: DefaultTreeAdapterTypes.Element = {
    nodeName: source.nodeName,
    tagName: source.tagName,
    attrs: source.attrs.map((a) => ({ name: a.name, value: a.value })),
    namespaceURI: source.namespaceURI,
    parentNode,
    childNodes: [],
  }
  const tag = cloned.tagName.toLowerCase()
  if (tag !== 'script' && tag !== 'style') {
    setAttr(cloned, 'data-rosco-id', generateUniqueRoscoId(usedIds))
  }
  cloned.childNodes = source.childNodes.map((child) => {
    if (isElementNode(child)) {
      return cloneAstSubtreeWithFreshIds(child, cloned, usedIds)
    }
    if (isTextNode(child)) {
      return { nodeName: '#text', value: child.value, parentNode: cloned }
    }
    return { ...child, parentNode: cloned } as DefaultTreeAdapterTypes.ChildNode
  })
  return cloned
}

function isDescendantElement(
  ancestor: DefaultTreeAdapterTypes.Element,
  candidate: DefaultTreeAdapterTypes.Node,
): boolean {
  let cur: DefaultTreeAdapterTypes.ParentNode | null = 'parentNode' in candidate ? candidate.parentNode : null
  while (cur) {
    if (cur === ancestor) return true
    cur = 'parentNode' in cur ? cur.parentNode : null
  }
  return false
}

export interface ApplyDomPatchOptions {
  artifact: DesignArtifact
  html: string
  op: DomPatchOp
  artifactsDir?: string
  writeFile?: WriteFileFn
}

function defaultWriteFile(absPath: string, content: string): void {
  writeFileSync(absPath, content, 'utf8')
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

function serializeStyleMap(map: Map<string, string>): string {
  return [...map.entries()].map(([k, v]) => `${k}: ${v}`).join('; ')
}

const FLOW_RESET_PROPS = [
  'inset',
  'inset-block',
  'inset-inline',
  'left',
  'top',
  'right',
  'bottom',
  'translate',
  'float',
]

function stripAbsolutePlacementStyles(el: DefaultTreeAdapterTypes.Element): void {
  const styleMap = parseStyleMap(getAttr(el, 'style'))
  if (styleMap.size === 0) return
  const pos = (styleMap.get('position') ?? '').toLowerCase()
  const wasFloating = pos === 'absolute' || pos === 'fixed'
  if (wasFloating) {
    styleMap.delete('position')
    styleMap.delete('z-index')
  }
  for (const prop of FLOW_RESET_PROPS) {
    styleMap.delete(prop)
  }
  const nextStyle = serializeStyleMap(styleMap)
  if (nextStyle) setAttr(el, 'style', nextStyle)
  else removeAttr(el, 'style')
}

function buildElementCssPath(el: DefaultTreeAdapterTypes.Element): string {
  const tag = el.tagName.toLowerCase()
  if (tag === 'body') return 'body'
  if (tag === 'html') return 'html'
  const parts: string[] = []
  let cur: DefaultTreeAdapterTypes.Element | null = el
  while (cur) {
    const curTag = cur.tagName.toLowerCase()
    if (curTag === 'body') {
      parts.unshift('body')
      break
    }
    if (curTag === 'html') break
    const parent: DefaultTreeAdapterTypes.ParentNode | null = cur.parentNode
    let nth = 1
    if (parent) {
      let seen = 0
      for (const sib of parent.childNodes) {
        if (!isElementNode(sib) || sib.tagName.toLowerCase() !== curTag) continue
        seen += 1
        if (sib === cur) {
          nth = seen
          break
        }
      }
    }
    parts.unshift(`${curTag}:nth-of-type(${nth})`)
    cur = parent && isElementNode(parent) ? parent : null
  }
  return parts.join(' > ')
}

function isOpaqueBackgroundValue(val: string | undefined): boolean {
  if (!val) return false
  const clean = val
    .replace(/!\s*important\s*$/i, '')
    .trim()
    .toLowerCase()
  if (
    !clean ||
    clean === 'transparent' ||
    clean === 'none' ||
    clean === 'initial' ||
    clean === 'inherit' ||
    clean === 'unset'
  ) {
    return false
  }
  if (/^rgba\(\s*[\d.]+\s*,\s*[\d.]+\s*,\s*[\d.]+\s*,\s*0(?:\.0+)?\s*\)$/.test(clean)) return false
  if (/^hsla\(\s*[\d.a-z]+\s*,\s*[\d.% ]+\s*,\s*[\d.% ]+\s*,\s*0(?:\.0+)?\s*\)$/.test(clean)) return false
  return true
}

function formatElementRef(el: DefaultTreeAdapterTypes.Element): string {
  const roscoId = getAttr(el, 'data-rosco-id')?.trim()
  if (roscoId) return `data-rosco-id="${roscoId}"`
  return `selector "${buildElementCssPath(el)}"`
}

function formatCompactElementSnippet(el: DefaultTreeAdapterTypes.Element): string {
  const tag = el.tagName.toLowerCase()
  const attrs = el.attrs
    .filter((a) => a.name !== 'data-rosco-temp')
    .map((a) => `${a.name}="${a.value.length > 120 ? `${a.value.slice(0, 117)}...` : a.value}"`)
    .join(' ')
  const openTag = attrs ? `<${tag} ${attrs}>` : `<${tag}>`
  if (VOID_TAGS.has(tag)) return openTag.slice(0, 260)
  const text = directNodeText(el)
  const childElements = elementChildrenOf(el).filter((c) => {
    const ct = c.tagName.toLowerCase()
    return ct !== 'script' && ct !== 'style'
  })
  const inner = text
    ? text
    : childElements.length > 0
      ? `... (${childElements.length} child element${childElements.length === 1 ? '' : 's'})`
      : ''
  const snippet = `${openTag}${inner}</${tag}>`
  return snippet.length > 260 ? `${snippet.slice(0, 257)}...` : snippet
}

function resolveTargetElement(
  doc: DefaultTreeAdapterTypes.Document,
  idMap: Map<string, DefaultTreeAdapterTypes.Element>,
  target: string,
): DefaultTreeAdapterTypes.Element | null {
  return idMap.get(target) ?? resolveElementByCssPath(doc, target) ?? findElementByCssSelector(doc, target)
}

interface TrackedMutation {
  target: string
  el: DefaultTreeAdapterTypes.Element
  editedStyleProps: Set<string>
  deleted?: boolean
  deletedSelector?: string
  deletedRoscoId?: string
  deletedTag?: string
}

function buildPatchVerification(
  doc: DefaultTreeAdapterTypes.Document,
  mutations: readonly TrackedMutation[],
): PatchTargetVerification[] {
  if (mutations.length === 0) return []
  const cssRules = parseStylesheetRules(collectCssText(doc))
  const out: PatchTargetVerification[] = []

  for (const item of mutations) {
    if (item.deleted) {
      out.push({
        target: item.target,
        resolvedSelector: item.deletedSelector ?? item.target,
        ...(item.deletedRoscoId ? { dataRoscoId: item.deletedRoscoId } : {}),
        tag: item.deletedTag ?? 'unknown',
        snippet: '<deleted>',
      })
      continue
    }

    const el = item.el
    const resolvedSelector = buildElementCssPath(el)
    const dataRoscoId = getAttr(el, 'data-rosco-id')?.trim() || undefined
    const inlineStyle = getAttr(el, 'style')?.trim() || undefined
    const inlineMap = parseStyleMap(inlineStyle ?? null)
    const warnings: string[] = []

    // 1. Check matching <style> !important overrides for edited CSS properties
    if (item.editedStyleProps.size > 0) {
      const checkedRules = new Set<string>()
      for (const prop of item.editedStyleProps) {
        const inlineRaw = inlineMap.get(prop) ?? ''
        const inlineImportant = /!\s*important\s*$/i.test(inlineRaw)
        if (inlineImportant) continue
        const relatedProps =
          prop === 'background-color'
            ? ['background-color', 'background']
            : prop === 'background'
              ? ['background', 'background-color']
              : [prop]
        for (const rule of cssRules) {
          if (!ruleMatchesElement(el, rule)) continue
          for (const rp of relatedProps) {
            const decl = rule.declarations.get(rp)
            if (decl?.important) {
              const key = `${rule.selector}|${rp}`
              if (!checkedRules.has(key)) {
                checkedRules.add(key)
                warnings.push(
                  `Stylesheet rule "${rule.selector}" sets "${rp}: ${decl.value} !important", which overrides inline "${prop}".`,
                )
              }
            }
          }
        }
      }

      // Check inline background vs background-color conflict
      if (item.editedStyleProps.has('background-color') && !item.editedStyleProps.has('background')) {
        const existingBg = inlineMap.get('background')
        if (existingBg) {
          warnings.push(
            `Inline "background: ${existingBg}" is still set on this element and may override "background-color".`,
          )
        }
      }
    }

    // 2. Check child containers with opaque backgrounds that may visually shadow container/body background edits
    const editedBackground = item.editedStyleProps.has('background') || item.editedStyleProps.has('background-color')
    if (editedBackground) {
      const shadowingChildren: string[] = []
      const inspectChildren = (parent: DefaultTreeAdapterTypes.Element, depth: number): void => {
        if (depth > 2 || shadowingChildren.length >= 3) return
        const children = elementChildrenOf(parent).filter((c) => {
          const ct = c.tagName.toLowerCase()
          return ct !== 'script' && ct !== 'style'
        })
        for (const child of children) {
          if (shadowingChildren.length >= 3) break
          const childHints = computeElementStyleHints(child, cssRules)
          const childBgProp = isOpaqueBackgroundValue(childHints['background-color'])
            ? 'background-color'
            : isOpaqueBackgroundValue(childHints.background)
              ? 'background'
              : null
          if (childBgProp) {
            const bgVal = childHints[childBgProp]!
            shadowingChildren.push(
              `Child <${child.tagName.toLowerCase()}> (${formatElementRef(child)}) has opaque ${childBgProp}: ${bgVal}, which may visually shadow "${item.target}"'s background.`,
            )
          } else if (children.length === 1) {
            // Unwrap single-child layout wrappers (e.g. body > .app > .page)
            inspectChildren(child, depth + 1)
          }
        }
      }
      inspectChildren(el, 1)
      warnings.push(...shadowingChildren)
    }

    // 3. Check hidden ancestors
    let anc: DefaultTreeAdapterTypes.ParentNode | null = el.parentNode
    while (anc && isElementNode(anc)) {
      const ancTag = anc.tagName.toLowerCase()
      if (ancTag === 'html') break
      const ancHints = computeElementStyleHints(anc, cssRules)
      if (ancHints.display?.toLowerCase() === 'none') {
        warnings.push(
          `Ancestor <${ancTag}> (${formatElementRef(anc)}) has display: none, which hides "${item.target}".`,
        )
        break
      }
      anc = anc.parentNode
    }

    out.push({
      target: item.target,
      resolvedSelector,
      ...(dataRoscoId ? { dataRoscoId } : {}),
      tag: el.tagName.toLowerCase(),
      ...(inlineStyle ? { inlineStyle } : {}),
      snippet: formatCompactElementSnippet(el),
      ...(warnings.length > 0 ? { warnings } : {}),
    })
  }

  return out
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hasForbiddenMarkup(fragment: DefaultTreeAdapterTypes.DocumentFragment): string | null {
  let bad: string | null = null
  const walk = (parent: DefaultTreeAdapterTypes.ParentNode): void => {
    if (bad) return
    for (const child of parent.childNodes) {
      if (isTextNode(child) && child.value.includes('{{')) {
        bad = 'Mustache "{{...}}" interpolation is forbidden.'
        return
      }
      if (!isElementNode(child)) continue
      for (const attr of child.attrs) {
        const lower = attr.name.toLowerCase()
        if (FORBIDDEN_ATTRS.has(lower)) {
          bad = `Forbidden attribute "${attr.name}" in insert_html.`
          return
        }
        if (attr.value.includes('{{')) {
          bad = 'Mustache "{{...}}" interpolation is forbidden.'
          return
        }
        if (lower === 'data-field') {
          const check = validateDataFieldPath(attr.value)
          if (!check.ok) {
            bad = check.warning
            return
          }
        }
      }
      walk(child)
    }
  }
  walk(fragment)
  return bad
}

function refused(reason: string): DomPatchResult {
  return { ok: false, disposition: 'REFUSED', reason, updatedFiles: [] }
}

export interface ApplyBatchDomPatchOptions {
  artifact: DesignArtifact
  html: string
  operations: readonly BatchPatchOperation[]
  artifactsDir?: string
  writeFile?: WriteFileFn
}

function batchRefused(reason: string, failedIndex?: number, failedNodeId?: string): BatchPatchResult {
  return {
    ok: false,
    disposition: 'REFUSED',
    appliedCount: 0,
    ...(failedIndex !== undefined ? { failedIndex } : {}),
    ...(failedNodeId !== undefined ? { failedNodeId } : {}),
    reason,
    updatedFiles: [],
  }
}

function stageDataFieldWrite(params: {
  artifactsDir: string
  baseName: string
  primaryHtmlPath: string
  fieldPath: string
  value: string
  stagedFiles: Map<string, string>
}): { ok: true; data: Record<string, unknown> } | { ok: false; reason: string } {
  const { artifactsDir, baseName, primaryHtmlPath, fieldPath, value, stagedFiles } = params
  const validation = validateDataFieldPath(fieldPath)
  if (!validation.ok) {
    return { ok: false, reason: validation.warning }
  }

  const dataPath = path.resolve(path.join(artifactsDir, `${baseName}.data.yaml`))
  let yamlDoc: YamlDocument
  const existingYaml = stagedFiles.get(dataPath) ?? (existsSync(dataPath) ? readFileSync(dataPath, 'utf8') : undefined)
  if (existingYaml !== undefined) {
    yamlDoc = yamlParseDocument(existingYaml)
    if (yamlDoc.errors.length > 0) {
      return { ok: false, reason: `Cannot update ${path.basename(dataPath)}: ${yamlDoc.errors[0]!.message}` }
    }
  } else {
    yamlDoc = new YamlDocument({})
  }

  if (yamlDoc.contents === null) {
    yamlDoc.contents = yamlDoc.createNode({})
  }
  if (!(yamlDoc.contents instanceof YAMLMap)) {
    return { ok: false, reason: `${path.basename(dataPath)} root must be a YAML map.` }
  }

  let cursor: YAMLMap = yamlDoc.contents
  for (let i = 0; i < validation.segments.length - 1; i++) {
    const seg = validation.segments[i]!
    const existing = cursor.get(seg, true)
    if (existing === undefined || existing === null) {
      const nextMap = new YAMLMap()
      cursor.set(seg, nextMap)
      cursor = nextMap
    } else if (existing instanceof YAMLMap) {
      cursor = existing
    } else {
      return {
        ok: false,
        reason: `Cannot write "${fieldPath}": intermediate segment "${seg}" is not a YAML map.`,
      }
    }
  }

  const leafKey = validation.segments[validation.segments.length - 1]!
  cursor.set(leafKey, value)

  const nextYaml = yamlDoc.toString()
  stagedFiles.set(dataPath, nextYaml)
  const parsedYaml = parseDataYaml(nextYaml)

  const resolvedPrimary = path.resolve(primaryHtmlPath)
  for (const siblingPath of findSiblingHtmlFiles(artifactsDir, baseName)) {
    const resolvedSibling = path.resolve(siblingPath)
    if (resolvedSibling === resolvedPrimary) continue
    const siblingHtml = stagedFiles.get(resolvedSibling) ?? readFileSync(resolvedSibling, 'utf8')
    const synced = syncDataToHtml(siblingHtml, parsedYaml.data, { dataPath, htmlPath: resolvedSibling })
    if (synced.changed) {
      stagedFiles.set(resolvedSibling, synced.html)
    }
  }

  return { ok: true, data: parsedYaml.data }
}

function hasForbiddenInFragment(fragment: DefaultTreeAdapterTypes.DocumentFragment): string | null {
  const baseErr = hasForbiddenMarkup(fragment)
  if (baseErr) return baseErr
  let leafErr: string | null = null
  const walk = (parent: DefaultTreeAdapterTypes.ParentNode): void => {
    if (leafErr) return
    for (const child of parent.childNodes) {
      if (!isElementNode(child)) continue
      const tag = child.tagName.toLowerCase()
      const field = getAttr(child, 'data-field')
      if (field !== null && tag !== 'img' && tag !== 'a' && !isLeafTextElement(child)) {
        leafErr = `data-field="${field}" on <${tag}> must be a leaf element with no child HTML tags.`
        return
      }
      walk(child)
    }
  }
  walk(fragment)
  return leafErr
}

/**
 * Execute multiple DOM operations against a cloned parse5 AST and staged file map.
 * Commits all updated files once on full success, or rolls back completely with zero writes on error.
 */
export function applyBatchDomPatch(options: ApplyBatchDomPatchOptions): BatchPatchResult {
  const {
    artifact,
    html,
    operations,
    artifactsDir = path.dirname(artifact.htmlPath),
    writeFile = defaultWriteFile,
  } = options

  if (!Array.isArray(operations) || operations.length === 0) {
    return batchRefused('batch_patch requires a non-empty operations array.')
  }

  const primaryHtmlPath = path.resolve(artifact.htmlPath)
  const doc = parse5.parse(html)
  let idMap = indexElementsByRoscoId(doc)
  const stagedFiles = new Map<string, string>()
  const trackedMutations: TrackedMutation[] = []

  for (let i = 0; i < operations.length; i++) {
    const rawInputOp = operations[i]!
    const rawOp = rawInputOp as unknown as Record<string, unknown>
    const stylesInput =
      rawInputOp.styles ??
      (isRecord(rawOp.style) ? (rawOp.style as Record<string, string>) : undefined) ??
      (isRecord(rawOp.css) ? (rawOp.css as Record<string, string>) : undefined)
    const textInput = rawInputOp.text ?? (typeof rawOp.textContent === 'string' ? rawOp.textContent : undefined)
    const attrsInput =
      rawInputOp.attrs ?? (isRecord(rawOp.attributes) ? (rawOp.attributes as Record<string, string | null>) : undefined)
    const op: BatchPatchOperation =
      stylesInput !== rawInputOp.styles || textInput !== rawInputOp.text || attrsInput !== rawInputOp.attrs
        ? { ...rawInputOp, styles: stylesInput, text: textInput, attrs: attrsInput }
        : rawInputOp
    const rawId =
      typeof op.id === 'string'
        ? op.id
        : typeof rawOp.nodeId === 'string'
          ? rawOp.nodeId
          : typeof rawOp.selector === 'string'
            ? rawOp.selector
            : typeof rawOp.target === 'string'
              ? rawOp.target
              : ''
    const nodeId = rawId.trim()
    if (!nodeId) {
      return batchRefused(`Operation at index ${i} requires a non-empty node id.`, i, op.id)
    }

    const el = resolveTargetElement(doc, idMap, nodeId)
    if (!el) {
      return batchRefused(`Element with data-rosco-id="${nodeId}" not found in artifact "${artifact.id}".`, i, nodeId)
    }

    if (op.op === 'reorder_node') {
      const tag = el.tagName.toLowerCase()
      if (tag === 'html' || tag === 'head' || tag === 'body' || !el.parentNode) {
        return batchRefused(`Cannot reorder <${tag}> element.`, i, nodeId)
      }
      const targetId = typeof op.targetId === 'string' ? op.targetId.trim() : ''
      if (!targetId) {
        return batchRefused(`reorder_node at index ${i} requires a non-empty targetId.`, i, nodeId)
      }
      const place = op.place ?? 'after'
      if (place !== 'before' && place !== 'after' && place !== 'inside') {
        return batchRefused(`reorder_node place must be "before", "after", or "inside".`, i, nodeId)
      }
      const targetEl =
        targetId === 'body' && place === 'inside' ? findBodyElement(doc) : resolveTargetElement(doc, idMap, targetId)
      if (!targetEl) {
        return batchRefused(
          `Target element with data-rosco-id="${targetId}" not found in artifact "${artifact.id}".`,
          i,
          targetId,
        )
      }
      if (el === targetEl || isDescendantElement(el, targetEl)) {
        return batchRefused(`Cannot move node "${nodeId}" into itself or its own descendant.`, i, nodeId)
      }
      let destParent: DefaultTreeAdapterTypes.Element | null = null
      if (place === 'inside') {
        const targetTag = targetEl.tagName.toLowerCase()
        if (VOID_TAGS.has(targetTag)) {
          return batchRefused(`Cannot move node "${nodeId}" inside void element <${targetTag}>.`, i, targetId)
        }
        el.parentNode.childNodes = el.parentNode.childNodes.filter((child) => child !== el)
        el.parentNode = targetEl
        targetEl.childNodes.push(el)
        destParent = targetEl
      } else {
        const targetTag = targetEl.tagName.toLowerCase()
        if (targetTag === 'html' || targetTag === 'head' || targetTag === 'body' || !targetEl.parentNode) {
          return batchRefused(`Cannot place node "${place}" <${targetTag}>.`, i, targetId)
        }
        el.parentNode.childNodes = el.parentNode.childNodes.filter((child) => child !== el)
        const targetParent = targetEl.parentNode
        const targetIndex = targetParent.childNodes.indexOf(targetEl)
        const insertIndex = place === 'before' ? targetIndex : targetIndex + 1
        el.parentNode = targetParent
        targetParent.childNodes.splice(insertIndex, 0, el)
        destParent = isElementNode(targetParent) ? targetParent : null
      }
      if (destParent && isFlexOrGridContainer(doc, destParent)) {
        stripAbsolutePlacementStyles(el)
      }
      idMap = indexElementsByRoscoId(doc)
      trackedMutations.push({ target: nodeId, el, editedStyleProps: new Set() })
      continue
    }

    if (op.op === 'duplicate_node') {
      const tag = el.tagName.toLowerCase()
      if (tag === 'html' || tag === 'head' || tag === 'body' || !el.parentNode) {
        return batchRefused(`Cannot duplicate <${tag}> element.`, i, nodeId)
      }
      const usedIds = new Set(idMap.keys())
      const cloned = cloneAstSubtreeWithFreshIds(el, el.parentNode, usedIds)
      const siblings = el.parentNode.childNodes
      const idx = siblings.indexOf(el)
      siblings.splice(idx + 1, 0, cloned)
      idMap = indexElementsByRoscoId(doc)
      trackedMutations.push({ target: nodeId, el: cloned, editedStyleProps: new Set() })
      continue
    }

    const hasMutation =
      op.delete === true ||
      op.styles !== undefined ||
      op.attrs !== undefined ||
      op.html !== undefined ||
      op.text !== undefined ||
      op.positionMode !== undefined
    if (!hasMutation) {
      return batchRefused(`Operation at index ${i} for node "${nodeId}" specifies no changes.`, i, nodeId)
    }

    if (op.delete === true) {
      if (
        op.styles !== undefined ||
        op.attrs !== undefined ||
        op.html !== undefined ||
        op.text !== undefined ||
        op.positionMode !== undefined
      ) {
        return batchRefused(`Operation at index ${i} cannot combine delete with other edits.`, i, nodeId)
      }
      const tag = el.tagName.toLowerCase()
      if (tag === 'html' || tag === 'head' || tag === 'body' || !el.parentNode) {
        return batchRefused(`Cannot delete <${tag}> element.`, i, nodeId)
      }
      const deletedSelector = buildElementCssPath(el)
      const deletedRoscoId = getAttr(el, 'data-rosco-id')?.trim() || undefined
      el.parentNode.childNodes = el.parentNode.childNodes.filter((child) => child !== el)
      idMap = indexElementsByRoscoId(doc)
      trackedMutations.push({
        target: nodeId,
        el,
        editedStyleProps: new Set(),
        deleted: true,
        deletedSelector,
        deletedRoscoId,
        deletedTag: tag,
      })
      continue
    }

    const editedStyleProps = new Set<string>()

    if (op.html !== undefined && op.text !== undefined) {
      return batchRefused(`Operation at index ${i} cannot specify both "html" and "text".`, i, nodeId)
    }

    if (op.attrs !== undefined) {
      if (!isRecord(op.attrs)) {
        return batchRefused(`Operation at index ${i} "attrs" must be an object.`, i, nodeId)
      }
      for (const [rawName, rawVal] of Object.entries(op.attrs)) {
        const name = rawName.trim()
        if (!name || /[\s"'<>/=]/.test(name)) {
          return batchRefused(`Invalid attribute name "${rawName}" at index ${i}.`, i, nodeId)
        }
        const lower = name.toLowerCase()
        if (FORBIDDEN_ATTRS.has(lower)) {
          return batchRefused(`Attribute "${name}" is forbidden by design-system guardrails.`, i, nodeId)
        }
        if (rawVal === null || rawVal === undefined) {
          removeAttr(el, name)
        } else {
          const strVal = String(rawVal)
          if (strVal.includes('{{')) {
            return batchRefused('Mustache "{{...}}" interpolation is forbidden in attributes.', i, nodeId)
          }
          if (lower === 'data-field') {
            const check = validateDataFieldPath(strVal)
            if (!check.ok) {
              return batchRefused(check.warning, i, nodeId)
            }
          }
          setAttr(el, name, strVal)
        }
      }
    }

    if (op.positionMode !== undefined) {
      const pm = op.positionMode
      if (!isRecord(pm) || (pm.mode !== 'flow' && pm.mode !== 'pinned')) {
        return batchRefused('positionMode.mode must be "flow" or "pinned".', i, nodeId)
      }
      if (pm.mode === 'flow') {
        stripAbsolutePlacementStyles(el)
      } else {
        const styleMap = parseStyleMap(getAttr(el, 'style'))
        styleMap.set('position', 'absolute')
        if (typeof pm.x === 'number' && Number.isFinite(pm.x)) styleMap.set('left', `${pm.x}px`)
        if (typeof pm.y === 'number' && Number.isFinite(pm.y)) styleMap.set('top', `${pm.y}px`)
        const nextStyle = serializeStyleMap(styleMap)
        if (nextStyle) setAttr(el, 'style', nextStyle)
        else removeAttr(el, 'style')
      }
    }

    if (op.styles !== undefined) {
      if (!isRecord(op.styles)) {
        return batchRefused(`Operation at index ${i} "styles" must be an object.`, i, nodeId)
      }
      const styleMap = parseStyleMap(getAttr(el, 'style'))
      for (const [rawProp, rawVal] of Object.entries(op.styles)) {
        const prop = normalizeCssProp(rawProp)
        if (!prop) continue
        if (rawVal === null || rawVal === undefined || rawVal === '') {
          styleMap.delete(prop)
        } else if (typeof rawVal === 'string' || typeof rawVal === 'number') {
          const valStr = String(rawVal).trim()
          if (valStr.includes('{{')) {
            return batchRefused('Mustache "{{...}}" interpolation is forbidden in styles.', i, nodeId)
          }
          styleMap.set(prop, valStr)
          editedStyleProps.add(prop)
        } else {
          return batchRefused(`Invalid style value for "${rawProp}" at index ${i}.`, i, nodeId)
        }
      }
      const nextStyle = serializeStyleMap(styleMap)
      if (nextStyle) setAttr(el, 'style', nextStyle)
      else removeAttr(el, 'style')
    }

    if (op.html !== undefined) {
      if (typeof op.html !== 'string') {
        return batchRefused(`Operation at index ${i} "html" must be a string.`, i, nodeId)
      }
      if (/shadowrootmode|data-bind\b|data-loop\b|\{\{/i.test(op.html)) {
        return batchRefused('batch_patch html rejected forbidden DSL or Shadow DOM syntax.', i, nodeId)
      }
      const fragment = parse5.parseFragment(el, op.html, {})
      const forbidden = hasForbiddenInFragment(fragment)
      if (forbidden) {
        return batchRefused(forbidden, i, nodeId)
      }
      for (const n of fragment.childNodes) n.parentNode = el
      el.childNodes = [...fragment.childNodes]
      idMap = indexElementsByRoscoId(doc)
    }

    if (op.text !== undefined) {
      if (typeof op.text !== 'string') {
        return batchRefused(`Operation at index ${i} "text" must be a string.`, i, nodeId)
      }
      const field = getAttr(el, 'data-field')
      const tag = el.tagName.toLowerCase()
      if (field !== null) {
        const validation = validateDataFieldPath(field)
        if (!validation.ok) {
          return batchRefused(validation.warning, i, nodeId)
        }
        if (tag !== 'img' && tag !== 'a' && !isLeafTextElement(el)) {
          return batchRefused(
            `Refused text update for data-field="${field}" on <${tag}> because the element contains child HTML tags.`,
            i,
            nodeId,
          )
        }
        const staged = stageDataFieldWrite({
          artifactsDir,
          baseName: artifact.name,
          primaryHtmlPath,
          fieldPath: field,
          value: op.text,
          stagedFiles,
        })
        if (!staged.ok) {
          return batchRefused(staged.reason, i, nodeId)
        }
        if (tag === 'img') setAttr(el, 'src', op.text)
        else if (tag === 'a') setAttr(el, 'href', op.text)
        else el.childNodes = [{ nodeName: '#text', value: op.text, parentNode: el }]
      } else {
        if (!isLeafTextElement(el)) {
          return batchRefused(
            `Refused text update on <${tag}> because the element contains child HTML tags.`,
            i,
            nodeId,
          )
        }
        el.childNodes = [{ nodeName: '#text', value: op.text, parentNode: el }]
      }
    }

    trackedMutations.push({ target: nodeId, el, editedStyleProps })
  }

  const verification = buildPatchVerification(doc, trackedMutations)
  stagedFiles.set(primaryHtmlPath, parse5.serialize(doc))
  const updatedFiles: string[] = []
  for (const [absPath, content] of stagedFiles) {
    writeFile(absPath, content)
    updatedFiles.push(absPath)
  }

  return {
    ok: true,
    disposition: 'CARRIED',
    appliedCount: operations.length,
    updatedFiles,
    ...(verification.length > 0 ? { verification } : {}),
  }
}

export function applyDomPatch(options: ApplyDomPatchOptions): DomPatchResult {
  const { artifact, html, op, artifactsDir = path.dirname(artifact.htmlPath), writeFile = defaultWriteFile } = options
  const doc = parse5.parse(html)
  const idMap = indexElementsByRoscoId(doc)
  const el = resolveTargetElement(doc, idMap, op.nodeId)

  if (!el) {
    return refused(`Element with data-rosco-id="${op.nodeId}" not found in artifact "${artifact.id}".`)
  }

  switch (op.action) {
    case 'update_styles': {
      const rawStyles = isRecord(op.payload.styles) ? op.payload.styles : op.payload
      const styleMap = parseStyleMap(getAttr(el, 'style'))
      const editedStyleProps = new Set<string>()
      for (const [rawProp, rawVal] of Object.entries(rawStyles)) {
        const prop = normalizeCssProp(rawProp)
        if (!prop || prop === 'styles') continue
        if (rawVal === null || rawVal === undefined || rawVal === '') {
          styleMap.delete(prop)
        } else if (typeof rawVal === 'string' || typeof rawVal === 'number') {
          styleMap.set(prop, String(rawVal).trim())
          editedStyleProps.add(prop)
        }
      }
      const nextStyle = serializeStyleMap(styleMap)
      if (nextStyle) setAttr(el, 'style', nextStyle)
      else removeAttr(el, 'style')

      const verification = buildPatchVerification(doc, [{ target: op.nodeId, el, editedStyleProps }])
      const nextHtml = parse5.serialize(doc)
      writeFile(artifact.htmlPath, nextHtml)
      return { ok: true, disposition: 'CARRIED', updatedFiles: [artifact.htmlPath], verification }
    }

    case 'update_text': {
      const text =
        typeof op.payload.text === 'string'
          ? op.payload.text
          : typeof op.payload.value === 'string'
            ? op.payload.value
            : null
      if (text === null) {
        return refused('update_text requires a string payload.text or payload.value.')
      }

      const field = getAttr(el, 'data-field')
      const tag = el.tagName.toLowerCase()

      if (field !== null) {
        const validation = validateDataFieldPath(field)
        if (!validation.ok) {
          return refused(validation.warning)
        }
        if (tag !== 'img' && tag !== 'a' && !isLeafTextElement(el)) {
          return refused(
            `Refused update_text for data-field="${field}" on <${tag}> because the element contains child HTML tags.`,
          )
        }
        const writeRes = writeDataFieldToWorkspace({
          artifactsDir,
          baseName: artifact.name,
          fieldPath: field,
          value: text,
          writeFile,
        })
        return {
          ok: writeRes.ok,
          disposition: writeRes.disposition,
          ...(writeRes.reason ? { reason: writeRes.reason } : {}),
          updatedFiles: writeRes.updatedFiles,
        }
      }

      if (!isLeafTextElement(el)) {
        return refused(`Refused update_text on <${tag}> because the element contains child HTML tags.`)
      }
      el.childNodes = [{ nodeName: '#text', value: text, parentNode: el }]
      const verification = buildPatchVerification(doc, [{ target: op.nodeId, el, editedStyleProps: new Set() }])
      const nextHtml = parse5.serialize(doc)
      writeFile(artifact.htmlPath, nextHtml)
      return { ok: true, disposition: 'CARRIED', updatedFiles: [artifact.htmlPath], verification }
    }

    case 'set_attr': {
      const name =
        typeof op.payload.name === 'string'
          ? op.payload.name.trim()
          : typeof op.payload.attr === 'string'
            ? op.payload.attr.trim()
            : ''
      if (!name || /[\s"'<>/=]/.test(name)) {
        return refused('set_attr requires a valid attribute name in payload.name.')
      }
      const lower = name.toLowerCase()
      if (FORBIDDEN_ATTRS.has(lower)) {
        return refused(`Attribute "${name}" is forbidden by design-system guardrails.`)
      }

      const value = op.payload.value
      if (value === null || value === undefined) {
        removeAttr(el, name)
      } else {
        const strVal = String(value)
        if (strVal.includes('{{')) {
          return refused('Mustache "{{...}}" interpolation is forbidden in attributes.')
        }
        if (lower === 'data-field') {
          const check = validateDataFieldPath(strVal)
          if (!check.ok) return refused(check.warning)
        }
        setAttr(el, name, strVal)
      }

      const editedStyleProps =
        lower === 'style' ? new Set(parseStyleMap(getAttr(el, 'style')).keys()) : new Set<string>()
      const verification = buildPatchVerification(doc, [{ target: op.nodeId, el, editedStyleProps }])
      const nextHtml = parse5.serialize(doc)
      writeFile(artifact.htmlPath, nextHtml)
      return { ok: true, disposition: 'CARRIED', updatedFiles: [artifact.htmlPath], verification }
    }

    case 'insert_html': {
      const fragmentHtml = typeof op.payload.html === 'string' ? op.payload.html : ''
      if (!fragmentHtml.trim()) {
        return refused('insert_html requires a non-empty payload.html string.')
      }
      if (/shadowrootmode|data-bind\b|data-loop\b|\{\{/i.test(fragmentHtml)) {
        return refused('insert_html rejected forbidden DSL or Shadow DOM syntax.')
      }

      const position = typeof op.payload.position === 'string' ? op.payload.position : 'beforeend'
      if (!['beforeend', 'afterbegin', 'beforebegin', 'afterend'].includes(position)) {
        return refused(`Unsupported insert_html position "${position}".`)
      }

      const parent = el.parentNode
      if ((position === 'beforebegin' || position === 'afterend') && !parent) {
        return refused('Cannot insert sibling relative to root node.')
      }

      const context = position === 'beforeend' || position === 'afterbegin' ? el : parent!
      const fragment = parse5.parseFragment(context, fragmentHtml, {})
      const forbidden = hasForbiddenMarkup(fragment)
      if (forbidden) return refused(forbidden)

      const nodes = fragment.childNodes
      if (position === 'beforeend') {
        for (const n of nodes) n.parentNode = el
        el.childNodes.push(...nodes)
      } else if (position === 'afterbegin') {
        for (const n of nodes) n.parentNode = el
        el.childNodes.unshift(...nodes)
      } else if (parent) {
        const idx = parent.childNodes.indexOf(el)
        for (const n of nodes) n.parentNode = parent
        const insertAt = position === 'beforebegin' ? idx : idx + 1
        parent.childNodes.splice(insertAt, 0, ...nodes)
      }

      const verification = buildPatchVerification(doc, [{ target: op.nodeId, el, editedStyleProps: new Set() }])
      const nextHtml = parse5.serialize(doc)
      writeFile(artifact.htmlPath, nextHtml)
      return { ok: true, disposition: 'CARRIED', updatedFiles: [artifact.htmlPath], verification }
    }

    case 'delete_node': {
      const tag = el.tagName.toLowerCase()
      if (tag === 'html' || tag === 'head' || tag === 'body' || !el.parentNode) {
        return refused(`Cannot delete <${tag}> element.`)
      }
      const deletedSelector = buildElementCssPath(el)
      const deletedRoscoId = getAttr(el, 'data-rosco-id')?.trim() || undefined
      el.parentNode.childNodes = el.parentNode.childNodes.filter((child) => child !== el)
      const verification = buildPatchVerification(doc, [
        {
          target: op.nodeId,
          el,
          editedStyleProps: new Set(),
          deleted: true,
          deletedSelector,
          deletedRoscoId,
          deletedTag: tag,
        },
      ])
      const nextHtml = parse5.serialize(doc)
      writeFile(artifact.htmlPath, nextHtml)
      return { ok: true, disposition: 'CARRIED', updatedFiles: [artifact.htmlPath], verification }
    }

    case 'set_position_mode': {
      const mode = op.payload.mode
      if (mode !== 'flow' && mode !== 'pinned') {
        return refused('set_position_mode requires payload.mode to be "flow" or "pinned".')
      }
      const styleMap = parseStyleMap(getAttr(el, 'style'))
      if (mode === 'flow') {
        if (styleMap.get('position') === 'absolute') {
          styleMap.delete('position')
        }
        styleMap.delete('top')
        styleMap.delete('left')
        styleMap.delete('right')
        styleMap.delete('bottom')
      } else {
        styleMap.set('position', 'absolute')
        if (typeof op.payload.x === 'number' && Number.isFinite(op.payload.x)) {
          styleMap.set('left', `${op.payload.x}px`)
        } else if (typeof op.payload.x === 'string' && op.payload.x.trim()) {
          styleMap.set('left', op.payload.x.trim())
        }
        if (typeof op.payload.y === 'number' && Number.isFinite(op.payload.y)) {
          styleMap.set('top', `${op.payload.y}px`)
        } else if (typeof op.payload.y === 'string' && op.payload.y.trim()) {
          styleMap.set('top', op.payload.y.trim())
        }
      }
      const nextStyle = serializeStyleMap(styleMap)
      if (nextStyle) setAttr(el, 'style', nextStyle)
      else removeAttr(el, 'style')

      const verification = buildPatchVerification(doc, [
        { target: op.nodeId, el, editedStyleProps: new Set(['position']) },
      ])
      const nextHtml = parse5.serialize(doc)
      writeFile(artifact.htmlPath, nextHtml)
      return { ok: true, disposition: 'CARRIED', updatedFiles: [artifact.htmlPath], verification }
    }
  }
}

export function stampElementRoscoId(
  html: string,
  selector: string,
): { elementId: string; html: string; changed: boolean } | null {
  const clean = selector.trim()
  if (!clean) return null
  const doc = parse5.parse(html)
  const el = findElementByCssSelector(doc, clean)
  if (!el) return null

  const existing = getAttr(el, 'data-rosco-id')?.trim()
  if (existing) {
    return { elementId: existing, html, changed: false }
  }

  const used = new Set<string>(indexElementsByRoscoId(doc).keys())
  let candidate = newElementId()
  while (used.has(candidate)) {
    candidate = newElementId()
  }
  setAttr(el, 'data-rosco-id', candidate)
  return { elementId: candidate, html: parse5.serialize(doc), changed: true }
}
