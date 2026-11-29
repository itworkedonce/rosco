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
import { indexElementsByDoopId } from './renderer.ts'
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

const FORBIDDEN_ATTRS = new Set(['data-bind', 'data-loop', 'shadowrootmode'])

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
  let idMap = indexElementsByDoopId(doc)
  const stagedFiles = new Map<string, string>()

  for (let i = 0; i < operations.length; i++) {
    const op = operations[i]!
    const nodeId = typeof op.id === 'string' ? op.id.trim() : ''
    if (!nodeId) {
      return batchRefused(`Operation at index ${i} requires a non-empty node id.`, i, op.id)
    }

    const el = idMap.get(nodeId)
    if (!el) {
      return batchRefused(`Element with data-doop-id="${nodeId}" not found in artifact "${artifact.id}".`, i, nodeId)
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
      idMap = indexElementsByDoopId(doc)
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
      const styleMap = parseStyleMap(getAttr(el, 'style'))
      if (pm.mode === 'flow') {
        if (styleMap.get('position') === 'absolute') styleMap.delete('position')
        styleMap.delete('top')
        styleMap.delete('left')
        styleMap.delete('right')
        styleMap.delete('bottom')
      } else {
        styleMap.set('position', 'absolute')
        if (typeof pm.x === 'number' && Number.isFinite(pm.x)) styleMap.set('left', `${pm.x}px`)
        if (typeof pm.y === 'number' && Number.isFinite(pm.y)) styleMap.set('top', `${pm.y}px`)
      }
      const nextStyle = serializeStyleMap(styleMap)
      if (nextStyle) setAttr(el, 'style', nextStyle)
      else removeAttr(el, 'style')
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
      idMap = indexElementsByDoopId(doc)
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
  const idMap = indexElementsByDoopId(doc)
  const el = idMap.get(op.nodeId)

  if (!el) {
    return refused(`Element with data-doop-id="${op.nodeId}" not found in artifact "${artifact.id}".`)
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
