import { writeFileSync } from 'node:fs'
import path from 'node:path'
import * as parse5 from 'parse5'
import type { DefaultTreeAdapterTypes } from 'parse5'
import type { DesignArtifact, DomPatchOp, DomPatchResult } from '../../local-contracts/src/index.ts'
import { indexElementsByDoopId } from './renderer.ts'
import {
  isElementNode,
  isLeafTextElement,
  isTextNode,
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
