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

function findBodyElement(doc: DefaultTreeAdapterTypes.Document): DefaultTreeAdapterTypes.Element | null {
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
 * Parse body elements from HTML and return an immutable `data-rosco-id` node hierarchy.
 */
export function extractDomTree(html: string): PluginDomNode[] {
  const doc = parse5.parse(html)
  const idMap = indexElementsByRoscoId(doc)
  const reverseMap = new Map<DefaultTreeAdapterTypes.Element, string>()
  for (const [id, el] of idMap) {
    reverseMap.set(el, id)
  }

  const root: DefaultTreeAdapterTypes.ParentNode = findBodyElement(doc) ?? doc

  const buildList = (parent: DefaultTreeAdapterTypes.ParentNode): PluginDomNode[] => {
    const nodes: PluginDomNode[] = []
    for (const child of parent.childNodes) {
      if (!isElementNode(child)) continue
      const tag = child.tagName.toLowerCase()
      if (tag === 'script' || tag === 'style') continue
      const id = reverseMap.get(child) ?? getAttr(child, 'data-rosco-id') ?? ''
      const nameAttr = getAttr(child, 'data-rosco-name')
      const idAttr = getAttr(child, 'id')
      const name = nameAttr ?? (idAttr ? `#${idAttr}` : undefined)
      const rawClass = getAttr(child, 'class') ?? ''
      const classes = rawClass.trim().split(/\s+/).filter(Boolean)
      const field = getAttr(child, 'data-field') ?? undefined
      const text = directNodeText(child)
      const children = buildList(child)
      nodes.push({
        id,
        tag,
        ...(name ? { name } : {}),
        ...(classes.length > 0 ? { classes } : {}),
        ...(field ? { field } : {}),
        ...(text ? { text } : {}),
        ...(children.length > 0 ? { children } : {}),
      })
    }
    return nodes
  }

  return buildList(root)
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

function parseStyleMap(styleValue: string | null): Map<string, string> {
  const map = new Map<string, string>()
  if (!styleValue) return map
  let current = ''
  let parenDepth = 0
  let quote: string | null = null
  const parts: string[] = []

  for (let i = 0; i < styleValue.length; i++) {
    const ch = styleValue[i]!
    if (quote) {
      current += ch
      if (ch === quote && styleValue[i - 1] !== '\\') quote = null
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      current += ch
      continue
    }
    if (ch === '(') parenDepth += 1
    else if (ch === ')' && parenDepth > 0) parenDepth -= 1
    else if (ch === ';' && parenDepth === 0) {
      parts.push(current)
      current = ''
      continue
    }
    current += ch
  }
  if (current.trim()) parts.push(current)

  for (const part of parts) {
    const colon = part.indexOf(':')
    if (colon === -1) continue
    const prop = part.slice(0, colon).trim().toLowerCase()
    const val = part.slice(colon + 1).trim()
    if (prop && val) map.set(prop, val)
  }
  return map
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

function collectCssText(root: DefaultTreeAdapterTypes.ParentNode): string {
  const parts: string[] = []
  for (const child of root.childNodes) {
    if (!isElementNode(child)) continue
    if (child.tagName.toLowerCase() === 'style') {
      for (const n of child.childNodes) {
        if (isTextNode(n)) parts.push(n.value)
      }
    } else {
      parts.push(collectCssText(child))
    }
  }
  return parts.join('\n')
}

function selectorMatchesSimple(el: DefaultTreeAdapterTypes.Element, selectorPart: string): boolean {
  const s = selectorPart.trim()
  if (!s) return false
  const tag = el.tagName.toLowerCase()
  const id = getAttr(el, 'id') ?? ''
  const classes = new Set((getAttr(el, 'class') ?? '').split(/\s+/).filter(Boolean))
  // Match simple selectors like `div`, `.row`, `#main`, `div.row`
  const tokenRe = /^(?:([a-zA-Z0-9-]+))?(?:#([a-zA-Z0-9_-]+))?(?:\.([a-zA-Z0-9_-]+))*$/
  if (!tokenRe.test(s)) return false
  const tagMatch = /^([a-zA-Z0-9-]+)/.exec(s)
  if (tagMatch && tagMatch[1]!.toLowerCase() !== tag) return false
  const idMatch = /#([a-zA-Z0-9_-]+)/.exec(s)
  if (idMatch && idMatch[1] !== id) return false
  for (const cm of s.matchAll(/\.([a-zA-Z0-9_-]+)/g)) {
    if (!classes.has(cm[1]!)) return false
  }
  return Boolean(tagMatch || idMatch || s.includes('.'))
}

function isFlexOrGridContainer(doc: DefaultTreeAdapterTypes.Document, el: DefaultTreeAdapterTypes.Element): boolean {
  const inlineDisplay = (parseStyleMap(getAttr(el, 'style')).get('display') ?? '').toLowerCase()
  if (/^(?:inline-)?(?:flex|grid)$/.test(inlineDisplay)) return true
  const css = collectCssText(doc)
  if (!css.includes('flex') && !css.includes('grid')) return false
  const ruleRe = /([^{}]+)\{([^{}]*)\}/g
  let match: RegExpExecArray | null
  let matchedDisplay = ''
  while ((match = ruleRe.exec(css)) !== null) {
    const selectors = match[1]!.split(',')
    const body = match[2]!
    if (selectors.some((sel) => selectorMatchesSimple(el, sel))) {
      const disp = parseStyleMap(body).get('display')
      if (disp) matchedDisplay = disp.toLowerCase()
    }
  }
  return /^(?:inline-)?(?:flex|grid)$/.test(matchedDisplay)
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

  for (let i = 0; i < operations.length; i++) {
    const op = operations[i]!
    const nodeId = typeof op.id === 'string' ? op.id.trim() : ''
    if (!nodeId) {
      return batchRefused(`Operation at index ${i} requires a non-empty node id.`, i, op.id)
    }

    const el = idMap.get(nodeId)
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
      const targetEl = targetId === 'body' && place === 'inside' ? findBodyElement(doc) : idMap.get(targetId)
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
      el.parentNode.childNodes = el.parentNode.childNodes.filter((child) => child !== el)
      idMap = indexElementsByRoscoId(doc)
      continue
    }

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
        const prop = rawProp.trim().toLowerCase()
        if (!prop) continue
        if (rawVal === null || rawVal === undefined || rawVal === '') {
          styleMap.delete(prop)
        } else if (typeof rawVal === 'string' || typeof rawVal === 'number') {
          const valStr = String(rawVal).trim()
          if (valStr.includes('{{')) {
            return batchRefused('Mustache "{{...}}" interpolation is forbidden in styles.', i, nodeId)
          }
          styleMap.set(prop, valStr)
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
  }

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
  }
}

export function applyDomPatch(options: ApplyDomPatchOptions): DomPatchResult {
  const { artifact, html, op, artifactsDir = path.dirname(artifact.htmlPath), writeFile = defaultWriteFile } = options
  const doc = parse5.parse(html)
  const idMap = indexElementsByRoscoId(doc)
  const el = idMap.get(op.nodeId)

  if (!el) {
    return refused(`Element with data-rosco-id="${op.nodeId}" not found in artifact "${artifact.id}".`)
  }

  switch (op.action) {
    case 'update_styles': {
      const rawStyles = isRecord(op.payload.styles) ? op.payload.styles : op.payload
      const styleMap = parseStyleMap(getAttr(el, 'style'))
      for (const [rawProp, rawVal] of Object.entries(rawStyles)) {
        const prop = rawProp.trim().toLowerCase()
        if (!prop || prop === 'styles') continue
        if (rawVal === null || rawVal === undefined || rawVal === '') {
          styleMap.delete(prop)
        } else if (typeof rawVal === 'string' || typeof rawVal === 'number') {
          styleMap.set(prop, String(rawVal).trim())
        }
      }
      const nextStyle = serializeStyleMap(styleMap)
      if (nextStyle) setAttr(el, 'style', nextStyle)
      else removeAttr(el, 'style')

      const nextHtml = parse5.serialize(doc)
      writeFile(artifact.htmlPath, nextHtml)
      return { ok: true, disposition: 'CARRIED', updatedFiles: [artifact.htmlPath] }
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
      const nextHtml = parse5.serialize(doc)
      writeFile(artifact.htmlPath, nextHtml)
      return { ok: true, disposition: 'CARRIED', updatedFiles: [artifact.htmlPath] }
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

      const nextHtml = parse5.serialize(doc)
      writeFile(artifact.htmlPath, nextHtml)
      return { ok: true, disposition: 'CARRIED', updatedFiles: [artifact.htmlPath] }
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

      const nextHtml = parse5.serialize(doc)
      writeFile(artifact.htmlPath, nextHtml)
      return { ok: true, disposition: 'CARRIED', updatedFiles: [artifact.htmlPath] }
    }

    case 'delete_node': {
      const tag = el.tagName.toLowerCase()
      if (tag === 'html' || tag === 'head' || tag === 'body' || !el.parentNode) {
        return refused(`Cannot delete <${tag}> element.`)
      }
      el.parentNode.childNodes = el.parentNode.childNodes.filter((child) => child !== el)
      const nextHtml = parse5.serialize(doc)
      writeFile(artifact.htmlPath, nextHtml)
      return { ok: true, disposition: 'CARRIED', updatedFiles: [artifact.htmlPath] }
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

      const nextHtml = parse5.serialize(doc)
      writeFile(artifact.htmlPath, nextHtml)
      return { ok: true, disposition: 'CARRIED', updatedFiles: [artifact.htmlPath] }
    }
  }
}

interface ParsedSelectorStep {
  combinator: '>' | ' ' | null
  tag: string | null
  id: string | null
  classes: string[]
  attrs: Array<{ name: string; value: string | null }>
  nthOfType: number | null
  nthChild: number | null
}

function splitSelectorTokens(selector: string): string[] {
  const tokens: string[] = []
  let current = ''
  let parenDepth = 0
  let bracketDepth = 0
  let quote: string | null = null
  for (let i = 0; i < selector.length; i++) {
    const ch = selector[i]!
    if (quote) {
      current += ch
      if (ch === quote && selector[i - 1] !== '\\') quote = null
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      current += ch
      continue
    }
    if (ch === '[') bracketDepth += 1
    else if (ch === ']' && bracketDepth > 0) bracketDepth -= 1
    else if (ch === '(') parenDepth += 1
    else if (ch === ')' && parenDepth > 0) parenDepth -= 1
    if (parenDepth === 0 && bracketDepth === 0) {
      if (ch === '>') {
        if (current.trim()) tokens.push(current.trim())
        tokens.push('>')
        current = ''
        continue
      }
      if (/\s/.test(ch)) {
        if (current.trim()) {
          tokens.push(current.trim())
          current = ''
        }
        continue
      }
    }
    current += ch
  }
  if (current.trim()) tokens.push(current.trim())
  return tokens
}

function parseSimpleSelector(raw: string, combinator: '>' | ' ' | null): ParsedSelectorStep {
  let rest = raw.trim()
  let nthOfType: number | null = null
  let nthChild: number | null = null

  rest = rest.replace(/:nth-of-type\((\d+)\)/gi, (_, n: string) => {
    nthOfType = Number(n)
    return ''
  })
  rest = rest.replace(/:nth-child\((\d+)\)/gi, (_, n: string) => {
    nthChild = Number(n)
    return ''
  })

  const attrs: Array<{ name: string; value: string | null }> = []
  rest = rest.replace(/\[([^\]]+)\]/g, (_, inner: string) => {
    const eq = inner.indexOf('=')
    if (eq === -1) {
      attrs.push({ name: inner.trim().toLowerCase(), value: null })
    } else {
      const name = inner.slice(0, eq).trim().toLowerCase()
      const rawVal = inner.slice(eq + 1).trim()
      const value =
        (rawVal.startsWith('"') && rawVal.endsWith('"')) || (rawVal.startsWith("'") && rawVal.endsWith("'"))
          ? rawVal.slice(1, -1)
          : rawVal
      attrs.push({ name, value })
    }
    return ''
  })

  let id: string | null = null
  const classes: string[] = []
  rest = rest.replace(/#([^.#:\s]+)/g, (_, val: string) => {
    id = val.replace(/\\(.)/g, '$1')
    return ''
  })
  rest = rest.replace(/\.([^.#:\s]+)/g, (_, cls: string) => {
    classes.push(cls.replace(/\\(.)/g, '$1'))
    return ''
  })

  const cleanTag = rest.replace(/\\(.)/g, '$1').trim().toLowerCase()
  const tag = cleanTag && cleanTag !== '*' ? cleanTag : null
  return { combinator, tag, id, classes, attrs, nthOfType, nthChild }
}

function elementChildrenOf(node: DefaultTreeAdapterTypes.ParentNode): DefaultTreeAdapterTypes.Element[] {
  return node.childNodes.filter((n): n is DefaultTreeAdapterTypes.Element => isElementNode(n))
}

function matchesSelectorStep(el: DefaultTreeAdapterTypes.Element, step: ParsedSelectorStep): boolean {
  if (step.tag && el.tagName.toLowerCase() !== step.tag) return false
  if (step.id !== null && getAttr(el, 'id') !== step.id) return false
  if (step.classes.length > 0) {
    const clsSet = new Set((getAttr(el, 'class') ?? '').split(/\s+/).filter(Boolean))
    for (const c of step.classes) {
      if (!clsSet.has(c)) return false
    }
  }
  for (const attr of step.attrs) {
    const actual = getAttr(el, attr.name)
    if (actual === null) return false
    if (attr.value !== null && actual !== attr.value) return false
  }
  if (step.nthOfType !== null && el.parentNode) {
    let idx = 0
    const tag = el.tagName.toLowerCase()
    for (const sib of elementChildrenOf(el.parentNode)) {
      if (sib.tagName.toLowerCase() === tag) {
        idx += 1
        if (sib === el) break
      }
    }
    if (idx !== step.nthOfType) return false
  }
  if (step.nthChild !== null && el.parentNode) {
    const idx = elementChildrenOf(el.parentNode).indexOf(el) + 1
    if (idx !== step.nthChild) return false
  }
  return true
}

function collectDescendantElements(
  root: DefaultTreeAdapterTypes.ParentNode,
  out: DefaultTreeAdapterTypes.Element[] = [],
): DefaultTreeAdapterTypes.Element[] {
  for (const child of root.childNodes) {
    if (!isElementNode(child)) continue
    out.push(child)
    collectDescendantElements(child, out)
  }
  return out
}

export function findElementByCssSelector(
  doc: DefaultTreeAdapterTypes.Document,
  selector: string,
): DefaultTreeAdapterTypes.Element | null {
  const clean = selector.trim()
  if (!clean) return null

  const tokens = splitSelectorTokens(clean)
  if (tokens.length === 0) return null

  const steps: ParsedSelectorStep[] = []
  let pendingCombinator: '>' | ' ' | null = null
  for (const token of tokens) {
    if (token === '>') {
      pendingCombinator = '>'
      continue
    }
    steps.push(parseSimpleSelector(token, steps.length === 0 ? null : (pendingCombinator ?? ' ')))
    pendingCombinator = null
  }
  if (steps.length === 0) return null

  const body = findBodyElement(doc)
  const firstStep = steps[0]!
  let matches: DefaultTreeAdapterTypes.Element[] = []

  if (firstStep.tag === 'html') {
    matches = collectDescendantElements(doc).filter((el) => matchesSelectorStep(el, firstStep))
  } else if (firstStep.tag === 'body' && body && matchesSelectorStep(body, firstStep)) {
    matches = [body]
  } else {
    const searchRoot: DefaultTreeAdapterTypes.ParentNode = body ?? doc
    matches = collectDescendantElements(searchRoot).filter((el) => matchesSelectorStep(el, firstStep))
  }

  for (let i = 1; i < steps.length; i++) {
    const step = steps[i]!
    const next: DefaultTreeAdapterTypes.Element[] = []
    const seen = new Set<DefaultTreeAdapterTypes.Element>()
    for (const parent of matches) {
      const pool = step.combinator === '>' ? elementChildrenOf(parent) : collectDescendantElements(parent)
      for (const candidate of pool) {
        if (!seen.has(candidate) && matchesSelectorStep(candidate, step)) {
          seen.add(candidate)
          next.push(candidate)
        }
      }
    }
    matches = next
    if (matches.length === 0) return null
  }

  return matches[0] ?? null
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
