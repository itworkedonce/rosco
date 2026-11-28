import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import * as parse5 from 'parse5'
import type { DefaultTreeAdapterTypes } from 'parse5'
import { Document as YamlDocument, YAMLMap, parse as yamlParse, parseDocument as yamlParseDocument } from 'yaml'
import type { DomPatchResult, ProjectionKind } from '../../local-contracts/src/index.ts'

export const NUMERIC_SEGMENT_RE = /(^|\.)\d+(\.|$)/

export type WriteFileFn = (absPath: string, content: string) => void

export type DataFieldValidation = { ok: true; segments: string[] } | { ok: false; warning: string }

export interface ParsedDataYaml {
  data: Record<string, unknown>
  warnings: string[]
}

export interface SyncHtmlOptions {
  dataPath?: string
  htmlPath?: string
}

export interface SyncHtmlResult {
  html: string
  changed: boolean
  warnings: string[]
  refused: Array<{ field: string; reason: string }>
}

export interface ReconcileResult {
  updatedFiles: string[]
  warnings: string[]
}

const PROJECTION_SUFFIXES: ReadonlyArray<readonly [string, ProjectionKind]> = [
  ['.web.html', 'web'],
  ['.slides.html', 'slides'],
  ['.spec.html', 'spec'],
  ['.scratchpad.html', 'scratchpad'],
]

function defaultWriteFile(absPath: string, content: string): void {
  writeFileSync(absPath, content, 'utf8')
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function validateDataFieldPath(fieldPath: string): DataFieldValidation {
  const trimmed = fieldPath.trim()
  if (!trimmed) {
    return { ok: false, warning: 'Invalid data-field path: path cannot be empty.' }
  }
  if (NUMERIC_SEGMENT_RE.test(trimmed)) {
    return {
      ok: false,
      warning: `Invalid data-field path "${fieldPath}": numeric array indices are forbidden. Use stable YAML map keys instead (e.g. "plans.pro.price").`,
    }
  }
  const segments = trimmed.split('.')
  if (segments.some((seg) => !seg)) {
    return {
      ok: false,
      warning: `Invalid data-field path "${fieldPath}": empty path segments are not allowed.`,
    }
  }
  return { ok: true, segments }
}

export function parseDataYaml(yamlContent: string): ParsedDataYaml {
  const warnings: string[] = []
  let parsed: unknown
  try {
    parsed = yamlParse(yamlContent)
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    return { data: {}, warnings: [`Failed to parse YAML: ${msg}`] }
  }
  if (parsed === null || parsed === undefined) {
    return { data: {}, warnings }
  }
  if (!isPlainObject(parsed)) {
    return {
      data: {},
      warnings: ['Root of .data.yaml must be a YAML mapping (keyed object), not a list or scalar.'],
    }
  }
  return { data: parsed, warnings }
}

export function getNestedMapValue(root: Record<string, unknown>, dotPath: string): unknown {
  const validation = validateDataFieldPath(dotPath)
  if (!validation.ok) return undefined
  let current: unknown = root
  for (const segment of validation.segments) {
    if (!isPlainObject(current)) return undefined
    if (!Object.prototype.hasOwnProperty.call(current, segment)) return undefined
    current = current[segment]
  }
  return current
}

export function isElementNode(node: DefaultTreeAdapterTypes.Node): node is DefaultTreeAdapterTypes.Element {
  return 'tagName' in node
}

export function isTextNode(node: DefaultTreeAdapterTypes.Node): node is DefaultTreeAdapterTypes.TextNode {
  return node.nodeName === '#text' && 'value' in node
}

export function isLeafTextElement(el: DefaultTreeAdapterTypes.Element): boolean {
  return !el.childNodes.some((child) => isElementNode(child))
}

export function artifactBaseName(
  filenameOrPath: string,
): { id: string; baseName: string; projection: ProjectionKind } | null {
  const base = path.basename(filenameOrPath)
  if (!base.toLowerCase().endsWith('.html')) return null
  for (const [suffix, projection] of PROJECTION_SUFFIXES) {
    if (base.toLowerCase().endsWith(suffix)) {
      const baseName = base.slice(0, base.length - suffix.length)
      if (!baseName) return null
      return { id: base.slice(0, base.length - '.html'.length), baseName, projection }
    }
  }
  const baseName = base.slice(0, base.length - '.html'.length)
  if (!baseName) return null
  return { id: baseName, baseName, projection: 'web' }
}

export function dataYamlBaseName(filenameOrPath: string): string | null {
  const base = path.basename(filenameOrPath)
  if (!base.toLowerCase().endsWith('.data.yaml')) return null
  const name = base.slice(0, base.length - '.data.yaml'.length)
  return name || null
}

function getAttr(el: DefaultTreeAdapterTypes.Element, name: string): string | null {
  const target = name.toLowerCase()
  const attr = el.attrs.find((a) => a.name.toLowerCase() === target)
  return attr ? attr.value : null
}

function setAttr(el: DefaultTreeAdapterTypes.Element, name: string, value: string): boolean {
  const target = name.toLowerCase()
  const existing = el.attrs.find((a) => a.name.toLowerCase() === target)
  if (existing) {
    if (existing.value === value) return false
    existing.value = value
    return true
  }
  el.attrs.push({ name, value })
  return true
}

function getLeafText(el: DefaultTreeAdapterTypes.Element): string {
  let text = ''
  for (const child of el.childNodes) {
    if (isTextNode(child)) text += child.value
  }
  return text
}

function setLeafText(el: DefaultTreeAdapterTypes.Element, value: string): boolean {
  const current = getLeafText(el)
  if (current === value && el.childNodes.length === 1 && el.childNodes[0]?.nodeName === '#text') {
    return false
  }
  if (current === value && el.childNodes.every((c) => c.nodeName === '#text')) {
    return false
  }
  const textNode: DefaultTreeAdapterTypes.TextNode = {
    nodeName: '#text',
    value,
    parentNode: el,
  }
  el.childNodes = [textNode]
  return true
}

function walkElements(
  node: DefaultTreeAdapterTypes.ParentNode,
  visit: (el: DefaultTreeAdapterTypes.Element) => void,
): void {
  for (const child of node.childNodes) {
    if (isElementNode(child)) {
      visit(child)
      walkElements(child, visit)
    }
  }
}

export function syncDataToHtml(
  html: string,
  data: Record<string, unknown> | null,
  options: SyncHtmlOptions = {},
): SyncHtmlResult {
  const doc = parse5.parse(html)
  const warnings: string[] = []
  const refused: Array<{ field: string; reason: string }> = []
  let changed = false
  let warnedMissingData = false

  walkElements(doc, (el) => {
    const field = getAttr(el, 'data-field')
    if (field === null) return

    const validation = validateDataFieldPath(field)
    if (!validation.ok) {
      warnings.push(validation.warning)
      return
    }

    if (data === null) {
      if (!warnedMissingData) {
        warnedMissingData = true
        const dataLabel = options.dataPath ? path.basename(options.dataPath) : 'sibling .data.yaml'
        const htmlLabel = options.htmlPath ? ` for ${path.basename(options.htmlPath)}` : ''
        warnings.push(`Missing ${dataLabel}${htmlLabel}; preserving inline HTML fallback content.`)
      }
      return
    }

    const rawValue = getNestedMapValue(data, field)
    if (rawValue === undefined || rawValue === null) return

    if (typeof rawValue !== 'string' && typeof rawValue !== 'number' && typeof rawValue !== 'boolean') {
      warnings.push(`data-field "${field}" resolved to a non-primitive value; skipping sync.`)
      return
    }
    const nextStr = String(rawValue)
    const tag = el.tagName.toLowerCase()

    if (tag === 'img') {
      if (setAttr(el, 'src', nextStr)) changed = true
      return
    }
    if (tag === 'a') {
      if (setAttr(el, 'href', nextStr)) changed = true
      return
    }

    if (!isLeafTextElement(el)) {
      const reason = `Refused text sync for data-field="${field}" on <${tag}> because it contains child HTML tags.`
      refused.push({ field, reason })
      warnings.push(reason)
      return
    }

    if (setLeafText(el, nextStr)) changed = true
  })

  return {
    html: changed ? parse5.serialize(doc) : html,
    changed,
    warnings,
    refused,
  }
}

export function findSiblingHtmlFiles(artifactsDir: string, baseName: string): string[] {
  if (!existsSync(artifactsDir)) return []
  const entries = readdirSync(artifactsDir, { withFileTypes: true })
  const out: string[] = []
  for (const entry of entries) {
    if (!entry.isFile()) continue
    const parsed = artifactBaseName(entry.name)
    if (parsed && parsed.baseName === baseName) {
      out.push(path.join(artifactsDir, entry.name))
    }
  }
  out.sort()
  return out
}

export function writeDataFieldToWorkspace(params: {
  artifactsDir: string
  baseName: string
  fieldPath: string
  value: string
  writeFile?: WriteFileFn
}): DomPatchResult & { warnings: string[] } {
  const { artifactsDir, baseName, fieldPath, value, writeFile = defaultWriteFile } = params
  const validation = validateDataFieldPath(fieldPath)
  if (!validation.ok) {
    return {
      ok: false,
      disposition: 'REFUSED',
      reason: validation.warning,
      updatedFiles: [],
      warnings: [validation.warning],
    }
  }

  const dataPath = path.join(artifactsDir, `${baseName}.data.yaml`)
  let yamlDoc: YamlDocument
  if (existsSync(dataPath)) {
    const rawYaml = readFileSync(dataPath, 'utf8')
    yamlDoc = yamlParseDocument(rawYaml)
    if (yamlDoc.errors.length > 0) {
      const reason = `Cannot update ${path.basename(dataPath)}: ${yamlDoc.errors[0]!.message}`
      return { ok: false, disposition: 'REFUSED', reason, updatedFiles: [], warnings: [reason] }
    }
  } else {
    yamlDoc = new YamlDocument({})
  }

  if (yamlDoc.contents === null) {
    yamlDoc.contents = yamlDoc.createNode({})
  }
  if (!(yamlDoc.contents instanceof YAMLMap)) {
    const reason = `${path.basename(dataPath)} root must be a YAML map.`
    return { ok: false, disposition: 'REFUSED', reason, updatedFiles: [], warnings: [reason] }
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
      const reason = `Cannot write "${fieldPath}": intermediate segment "${seg}" is not a YAML map.`
      return { ok: false, disposition: 'REFUSED', reason, updatedFiles: [], warnings: [reason] }
    }
  }

  const leafKey = validation.segments[validation.segments.length - 1]!
  cursor.set(leafKey, value)

  const nextYaml = yamlDoc.toString()
  writeFile(dataPath, nextYaml)
  const updatedFiles: string[] = [dataPath]
  const warnings: string[] = []

  const parsedYaml = parseDataYaml(nextYaml)
  warnings.push(...parsedYaml.warnings)

  for (const htmlPath of findSiblingHtmlFiles(artifactsDir, baseName)) {
    const html = readFileSync(htmlPath, 'utf8')
    const synced = syncDataToHtml(html, parsedYaml.data, { dataPath, htmlPath })
    warnings.push(...synced.warnings)
    if (synced.changed) {
      writeFile(htmlPath, synced.html)
      updatedFiles.push(htmlPath)
    }
  }

  return {
    ok: true,
    disposition: 'CARRIED',
    updatedFiles,
    warnings,
  }
}

export function reconcileArtifactsDir(
  artifactsDir: string,
  writeFile: WriteFileFn = defaultWriteFile,
): ReconcileResult {
  if (!existsSync(artifactsDir)) return { updatedFiles: [], warnings: [] }

  const entries = readdirSync(artifactsDir, { withFileTypes: true })
  const updatedFiles: string[] = []
  const warnings: string[] = []
  const parsedCache = new Map<string, ParsedDataYaml | null>()

  const getDataForBase = (baseName: string): { data: Record<string, unknown> | null; dataPath: string } => {
    const dataPath = path.join(artifactsDir, `${baseName}.data.yaml`)
    if (!parsedCache.has(baseName)) {
      if (!existsSync(dataPath)) {
        parsedCache.set(baseName, null)
      } else {
        const parsed = parseDataYaml(readFileSync(dataPath, 'utf8'))
        warnings.push(...parsed.warnings)
        parsedCache.set(baseName, parsed)
      }
    }
    const cached = parsedCache.get(baseName)
    return { data: cached ? cached.data : null, dataPath }
  }

  const htmlFiles = entries
    .filter((e) => e.isFile() && artifactBaseName(e.name) !== null)
    .map((e) => e.name)
    .sort()

  for (const filename of htmlFiles) {
    const info = artifactBaseName(filename)!
    const htmlPath = path.join(artifactsDir, filename)
    const html = readFileSync(htmlPath, 'utf8')
    const { data, dataPath } = getDataForBase(info.baseName)
    const synced = syncDataToHtml(html, data, { dataPath, htmlPath })
    warnings.push(...synced.warnings)
    if (synced.changed) {
      writeFile(htmlPath, synced.html)
      updatedFiles.push(htmlPath)
    }
  }

  return { updatedFiles, warnings }
}
