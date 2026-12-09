import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, watch, writeFileSync, type FSWatcher } from 'node:fs'
import path from 'node:path'
import type {
  BatchPatchOperation,
  BatchPatchResult,
  DesignArtifact,
  DomPatchOp,
  DomPatchResult,
} from '../../local-contracts/src/index.ts'
import type {
  MissingTokenReference,
  TokenDiffReport,
  TokenGardenReport,
  TokenUsageEntry,
} from '../../../shared/types.ts'
import {
  TOKEN_TYPES,
  isTokenName,
  normalizeTokenName,
  normalizeTokenValue,
  sortTokens,
  type DesignToken,
  type TokenType,
} from '../../../shared/designTokens.ts'
import type { CustomFont } from '../../../shared/fonts.ts'
import { fastContentHash, flushFileToDisk } from './fastIo.ts'
import { checkTokens, type TokenLintResult } from './linter.ts'
import { applyBatchDomPatch, applyDomPatch } from './patcher.ts'
import { renderPreviewDocument, renderStandaloneDocument } from './renderer.ts'
import {
  TokenUsageIndex,
  diffSessionTokens,
  findMissingTokens,
  gardenTokens,
  replaceMissingTokenRefsInHtml,
} from './tokenAwareness.ts'
import {
  artifactBaseName,
  dataYamlBaseName,
  parseDataYaml,
  reconcileArtifactsDir,
  syncDataToHtml,
  type WriteFileFn,
} from './sync.ts'

export interface StoredArtifactEntry {
  artifact: DesignArtifact
  html: string
  data?: Record<string, unknown>
}

export type DesignEngineEvent =
  | { type: 'artifact:upserted'; artifact: DesignArtifact; html: string }
  | { type: 'artifact:deleted'; artifactId: string }
  | { type: 'tokens:updated'; tokens: DesignToken[]; tokenThemes: string[]; tokensCss: string }
  | { type: 'components:updated'; tag: string }
  | { type: 'warning'; message: string }

export type DesignEngineListener = (event: DesignEngineEvent) => void

const WATCH_DEBOUNCE_MS = 15

function sha256(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex')
}

export function inferTokenType(name: string, value: string): TokenType {
  const lower = name.toLowerCase()
  if (lower.startsWith('--color-')) return 'color'
  if (lower.startsWith('--space-') || lower.startsWith('--spacing-')) return 'spacing'
  if (lower.startsWith('--radius-')) return 'radius'
  if (lower.startsWith('--opacity-')) return 'opacity'
  if (lower.startsWith('--container-')) return 'container'
  if (lower.startsWith('--breakpoint-')) return 'breakpoint'
  if (lower.startsWith('--font-weight-')) return 'fontWeight'
  if (lower.startsWith('--font-size-') || lower.startsWith('--text-')) return 'fontSize'
  if (lower.startsWith('--line-height-') || lower.startsWith('--leading-')) return 'lineHeight'
  if (lower.startsWith('--letter-spacing-') || lower.startsWith('--tracking-')) return 'letterSpacing'
  if (lower.startsWith('--font-')) return 'fontFamily'
  if (/^(?:#|rgb|hsl|oklch|oklab)/i.test(value.trim())) return 'color'
  return 'container'
}

export function parseTokensCss(css: string): { tokens: DesignToken[]; tokenThemes: string[] } {
  const cleaned = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const tokenMap = new Map<string, DesignToken>()
  const themeOrder: string[] = []
  const now = Date.now()

  const blockRe = /([^{}]+)\{([^{}]*)\}/g
  let match: RegExpExecArray | null
  while ((match = blockRe.exec(cleaned)) !== null) {
    const selector = match[1]!.trim()
    const body = match[2]!

    const themeMatch = /\[(?:data-(?:rosco-)?)?theme\s*=\s*['"]?([a-z0-9-]+)['"]?\s*\]/i.exec(selector)
    const themeName = themeMatch?.[1]?.toLowerCase()
    const isRoot = !themeName && /^:root\b/i.test(selector)
    if (!isRoot && !themeName) continue

    if (themeName && !themeOrder.includes(themeName)) {
      themeOrder.push(themeName)
    }

    for (const decl of body.split(';')) {
      const colon = decl.indexOf(':')
      if (colon === -1) continue
      const name = decl.slice(0, colon).trim()
      const val = decl.slice(colon + 1).trim()
      if (!isTokenName(name) || !val) continue

      const normalizedVal = normalizeTokenValue(val)
      if (normalizedVal === null) continue

      let token = tokenMap.get(name)
      if (!token) {
        const inferred = inferTokenType(name, normalizedVal)
        token = {
          name,
          type: (TOKEN_TYPES as readonly string[]).includes(inferred) ? inferred : 'container',
          value: normalizedVal,
          order: tokenMap.size + 1,
          updatedAt: now,
          updatedBy: 'tokens.css',
        }
        tokenMap.set(name, token)
      }

      if (isRoot) {
        token.value = normalizedVal
      } else if (themeName) {
        token.themes = { ...(token.themes ?? {}), [themeName]: normalizedVal }
      }
    }
  }

  return {
    tokens: sortTokens([...tokenMap.values()]),
    tokenThemes: themeOrder,
  }
}

export const FONT_HEADER_START = '/* @rosco-fonts:start */'
export const FONT_HEADER_END = '/* @rosco-fonts:end */'

const FONT_HEADER_RE = /^\s*\/\*\s*@rosco-fonts:start\s*\*\/[\s\S]*?\/\*\s*@rosco-fonts:end\s*\*\/\s*/

export function splitFontHeaderBlock(css: string): { header: string; body: string } {
  const match = FONT_HEADER_RE.exec(css)
  if (!match) return { header: '', body: css }
  return {
    header: match[0].trim(),
    body: css.slice(match[0].length),
  }
}

export function syncFontHeaderBlock(css: string, headerBlock: string): string {
  const { body } = splitFontHeaderBlock(css)
  const cleanHeader = headerBlock.trim()
  const cleanBody = body.replace(/^\r?\n+/, '')
  if (!cleanHeader) return cleanBody
  return cleanBody ? `${cleanHeader}\n\n${cleanBody}` : `${cleanHeader}\n`
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function patchTokenInCss(css: string, rawName: string, value: string, theme?: string): string {
  const { header, body: cssBody } = splitFontHeaderBlock(css)
  const name = normalizeTokenName(rawName)
  const targetBlockRe =
    !theme || theme === 'default'
      ? /(:root\s*\{)([^}]*)(\})/
      : new RegExp(
          `((?::root)?\\[(?:data-(?:rosco-)?)?theme\\s*=\\s*['"]?${escapeRegExp(theme)}['"]?\\]\\s*\\{)([^}]*)(\\})`,
        )

  const match = targetBlockRe.exec(cssBody)
  const declRe = new RegExp(`(^|\\n)([ \\t]*${escapeRegExp(name)}\\s*:\\s*)([^;\\n]+)(;?)`)

  let nextBody: string
  if (!match) {
    const selector = !theme || theme === 'default' ? ':root' : `[data-theme='${theme}']`
    const suffix = cssBody.endsWith('\n') || !cssBody ? '' : '\n'
    const prefix = cssBody ? `${cssBody}${suffix}\n` : ''
    nextBody = `${prefix}${selector} {\n  ${name}: ${value};\n}\n`
  } else {
    const blockStart = match[1]!
    const blockBody = match[2]!
    const blockEnd = match[3]!

    let updatedBody: string
    if (declRe.test(blockBody)) {
      updatedBody = blockBody.replace(
        declRe,
        (_match, p1: string, p2: string, _p3: string, p4: string) => `${p1}${p2}${value}${p4}`,
      )
    } else {
      const trailing = blockBody.endsWith('\n') ? '' : '\n'
      updatedBody = `${blockBody}${trailing}  ${name}: ${value};\n`
    }

    nextBody = `${cssBody.slice(0, match.index)}${blockStart}${updatedBody}${blockEnd}${cssBody.slice(match.index + match[0].length)}`
  }

  return syncFontHeaderBlock(nextBody, header)
}

export function removeTokenFromCss(css: string, rawName: string): string {
  const { header, body } = splitFontHeaderBlock(css)
  const name = normalizeTokenName(rawName)
  const declLineRe = new RegExp(`^[ \\t]*${escapeRegExp(name)}\\s*:[^;\\n]*;?[ \\t]*\\r?\\n?`, 'gm')
  return syncFontHeaderBlock(body.replace(declLineRe, ''), header)
}

export function renameTokenInCss(css: string, oldRawName: string, newRawName: string): string {
  const { header, body } = splitFontHeaderBlock(css)
  const oldName = normalizeTokenName(oldRawName)
  const newName = normalizeTokenName(newRawName)
  if (!oldName || !newName || oldName === newName) return css
  const declRe = new RegExp(`(^|\\n)([ \\t]*)${escapeRegExp(oldName)}(\\s*:)`, 'g')
  const varRe = new RegExp(`var\\(\\s*${escapeRegExp(oldName)}(\\s*[,)])`, 'g')
  const nextBody = body.replace(declRe, `$1$2${newName}$3`).replace(varRe, `var(${newName}$1`)
  return syncFontHeaderBlock(nextBody, header)
}

export class DesignEngine {
  readonly workspaceRoot: string
  readonly designDir: string
  readonly artifactsDir: string
  readonly componentsDir: string
  readonly tokensCssPath: string
  readonly designMdPath: string

  private tokensCss = ''
  private tokens: DesignToken[] = []
  private baseTokens: DesignToken[] = []
  private sessionOverrideCss = ''
  private tokenThemes: string[] = []
  private designRules = ''
  private components = new Map<string, string>()
  private artifacts = new Map<string, StoredArtifactEntry>()
  private tokenUsageIndex = new TokenUsageIndex()
  private lastWrittenHash = new Map<string, string>()
  private deletedPaths = new Set<string>()
  private echoSuppressedCount = 0
  private watchers: FSWatcher[] = []
  private debounceTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private listeners = new Set<DesignEngineListener>()
  private closed = false

  constructor(workspaceRoot: string) {
    this.workspaceRoot = path.resolve(workspaceRoot)
    this.designDir = path.join(this.workspaceRoot, 'design-system')
    this.artifactsDir = path.join(this.designDir, 'artifacts')
    this.componentsDir = path.join(this.designDir, 'components')
    this.tokensCssPath = path.join(this.designDir, 'tokens.css')
    this.designMdPath = path.join(this.designDir, 'DESIGN.md')
    this.loadAll()
  }

  subscribe(listener: DesignEngineListener): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private emit(event: DesignEngineEvent): void {
    for (const listener of this.listeners) {
      listener(event)
    }
  }

  recordSelfWrite(absPath: string, content: string): string {
    const resolved = path.resolve(absPath)
    const hash = fastContentHash(content)
    this.deletedPaths.delete(resolved)
    this.lastWrittenHash.set(resolved, hash)
    return hash
  }

  recordSelfDelete(absPath: string): void {
    const resolved = path.resolve(absPath)
    this.lastWrittenHash.delete(resolved)
    this.deletedPaths.add(resolved)
  }

  getEchoSuppressedCount(): number {
    return this.echoSuppressedCount
  }

  getLastWrittenHash(absPath: string): string | undefined {
    return this.lastWrittenHash.get(path.resolve(absPath))
  }

  writeFileSafe: WriteFileFn = (absPath: string, content: string): void => {
    const resolved = path.resolve(absPath)
    mkdirSync(path.dirname(resolved), { recursive: true })
    // Record hash BEFORE writing so fs.watch callbacks deterministically suppress self-writes.
    this.recordSelfWrite(resolved, content)
    writeFileSync(resolved, content, 'utf8')
  }

  async writeFileImmediate(absPath: string, content: string): Promise<void> {
    const resolved = path.resolve(absPath)
    this.recordSelfWrite(resolved, content)
    await flushFileToDisk(resolved, content)
  }

  deleteFileImmediate(absPath: string): void {
    const resolved = path.resolve(absPath)
    this.recordSelfDelete(resolved)
    rmSync(resolved, { force: true })
  }

  private isSelfDelete(absPath: string): boolean {
    const resolved = path.resolve(absPath)
    if (!this.deletedPaths.delete(resolved)) return false
    this.echoSuppressedCount += 1
    return true
  }

  private isSelfWrite(absPath: string, diskContent: string): boolean {
    const resolved = path.resolve(absPath)
    const incomingHash = fastContentHash(diskContent)
    const recorded = this.lastWrittenHash.get(resolved)
    if (recorded !== undefined && recorded === incomingHash) {
      this.echoSuppressedCount += 1
      return true
    }
    this.lastWrittenHash.set(resolved, incomingHash)
    return false
  }

  loadAll(): void {
    this.loadTokens()
    this.snapshotBaseTokens()
    this.loadDesignRules()
    this.loadComponents()

    const reconciled = reconcileArtifactsDir(this.artifactsDir, this.writeFileSafe)
    for (const warning of reconciled.warnings) {
      this.emit({ type: 'warning', message: warning })
    }
    this.loadArtifactsFromDisk()
  }

  snapshotBaseTokens(): void {
    this.baseTokens = this.tokens.map((t) => ({
      ...t,
      ...(t.themes ? { themes: { ...t.themes } } : {}),
    }))
  }

  getBaseTokens(): DesignToken[] {
    return this.baseTokens
  }

  getSessionOverrideCss(): string {
    return this.sessionOverrideCss
  }

  setSessionOverrideCss(css: string): void {
    this.sessionOverrideCss = css
  }

  getTokenUsageIndex(): TokenUsageIndex {
    return this.tokenUsageIndex
  }

  getTokenUsageMap(): Record<string, TokenUsageEntry> {
    return this.tokenUsageIndex.getTokenUsageMap()
  }

  getTokenDiff(): TokenDiffReport {
    return diffSessionTokens(this.baseTokens, this.tokens, this.tokenUsageIndex, this.sessionOverrideCss)
  }

  findMissingTokens(): MissingTokenReference[] {
    const list: Array<{ id: string; html: string }> = []
    for (const entry of this.artifacts.values()) {
      list.push({ id: entry.artifact.id, html: entry.html })
    }
    return findMissingTokens(list, this.tokens)
  }

  gardenTokens(): TokenGardenReport {
    return gardenTokens(this.tokens, this.tokenUsageIndex)
  }

  ensureLoaded(): void {
    this.loadTokens()
    this.loadDesignRules()
    this.loadComponents()
    this.loadArtifactsFromDisk()
  }

  private loadTokens(): void {
    if (!existsSync(this.tokensCssPath)) {
      this.tokensCss = ''
      this.tokens = []
      this.tokenThemes = []
      return
    }
    this.tokensCss = readFileSync(this.tokensCssPath, 'utf8')
    const parsed = parseTokensCss(this.tokensCss)
    this.tokens = parsed.tokens
    this.tokenThemes = parsed.tokenThemes
  }

  private loadDesignRules(): void {
    this.designRules = existsSync(this.designMdPath) ? readFileSync(this.designMdPath, 'utf8') : ''
  }

  private loadComponents(): void {
    this.components.clear()
    if (!existsSync(this.componentsDir)) return
    for (const entry of readdirSync(this.componentsDir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.html')) continue
      const tag = entry.name.slice(0, -'.html'.length).toLowerCase()
      this.components.set(tag, readFileSync(path.join(this.componentsDir, entry.name), 'utf8'))
    }
  }

  private loadArtifactsFromDisk(): void {
    this.artifacts.clear()
    if (!existsSync(this.artifactsDir)) return
    const entries = readdirSync(this.artifactsDir, { withFileTypes: true })
    const htmlFiles = entries
      .filter((e) => e.isFile() && artifactBaseName(e.name) !== null)
      .map((e) => e.name)
      .sort()

    for (const filename of htmlFiles) {
      const htmlPath = path.join(this.artifactsDir, filename)
      this.loadSingleArtifact(htmlPath, false)
    }
  }

  private loadSingleArtifact(htmlPath: string, reconcileIfDataExists: boolean): StoredArtifactEntry | null {
    const info = artifactBaseName(htmlPath)
    if (!info || !existsSync(htmlPath)) return null

    let html = readFileSync(htmlPath, 'utf8')
    const dataPath = path.join(this.artifactsDir, `${info.baseName}.data.yaml`)
    const hasData = existsSync(dataPath)
    let dataObj: Record<string, unknown> | undefined

    if (hasData) {
      const parsedYaml = parseDataYaml(readFileSync(dataPath, 'utf8'))
      for (const w of parsedYaml.warnings) this.emit({ type: 'warning', message: w })
      dataObj = parsedYaml.data
      if (reconcileIfDataExists) {
        const synced = syncDataToHtml(html, dataObj, { dataPath, htmlPath })
        for (const w of synced.warnings) this.emit({ type: 'warning', message: w })
        if (synced.changed) {
          html = synced.html
          this.writeFileSafe(htmlPath, html)
        }
      }
    } else if (reconcileIfDataExists) {
      const synced = syncDataToHtml(html, null, { dataPath, htmlPath })
      for (const w of synced.warnings) this.emit({ type: 'warning', message: w })
    }

    const artifact: DesignArtifact = {
      id: info.id,
      name: info.baseName,
      projection: info.projection,
      htmlPath,
      ...(hasData ? { dataPath } : {}),
      sha256: sha256(html),
    }

    const entry: StoredArtifactEntry = { artifact, html, ...(dataObj ? { data: dataObj } : {}) }
    this.artifacts.set(artifact.id, entry)
    this.tokenUsageIndex.updateArtifact(artifact.id, html)
    return entry
  }

  getTokensCss(): string {
    return this.tokensCss
  }

  getTokens(): DesignToken[] {
    return this.tokens
  }

  getTokenThemes(): string[] {
    return this.tokenThemes
  }

  getDesignRules(): string {
    return this.designRules
  }

  getComponents(): ReadonlyMap<string, string> {
    return this.components
  }

  private componentDependencyClosure(targetTag: string): Set<string> {
    const affected = new Set<string>([targetTag.toLowerCase()])
    let added = true
    while (added) {
      added = false
      for (const [compTag, compHtml] of this.components) {
        if (affected.has(compTag)) continue
        const lower = compHtml.toLowerCase()
        for (const dep of affected) {
          if (
            lower.includes(`<${dep}`) ||
            lower.includes(`component="${dep}"`) ||
            lower.includes(`component='${dep}'`)
          ) {
            affected.add(compTag)
            added = true
            break
          }
        }
      }
    }
    return affected
  }

  getComponentPath(tag: string): string {
    return path.join(this.componentsDir, `${tag.toLowerCase()}.html`)
  }

  upsertComponentImmediate(tag: string, html: string): { filePath: string; flushPromise: Promise<void> } {
    const cleanTag = tag.toLowerCase()
    const filePath = this.getComponentPath(cleanTag)
    this.components.set(cleanTag, html)
    const flushPromise = this.writeFileImmediate(filePath, html)
    return { filePath, flushPromise }
  }

  deleteComponentImmediate(tag: string): { filePath: string } {
    const cleanTag = tag.toLowerCase()
    const filePath = this.getComponentPath(cleanTag)
    this.components.delete(cleanTag)
    this.deleteFileImmediate(filePath)
    return { filePath }
  }

  listArtifacts(): DesignArtifact[] {
    return [...this.artifacts.values()].map((entry) => entry.artifact)
  }

  getArtifactEntry(id: string): StoredArtifactEntry | undefined {
    return this.artifacts.get(id)
  }

  getArtifact(id: string): DesignArtifact | undefined {
    return this.artifacts.get(id)?.artifact
  }

  renderPreview(
    frameId: string,
    overrideHtml?: string,
    fonts?: { googleFonts?: readonly string[]; customFonts?: readonly CustomFont[] },
  ): string | null {
    const entry = this.artifacts.get(frameId)
    const html = overrideHtml ?? entry?.html
    if (html === undefined) return null
    return renderPreviewDocument({
      frameId,
      html,
      tokensCss: this.tokensCss,
      ...(this.sessionOverrideCss ? { sessionOverrideCss: this.sessionOverrideCss } : {}),
      components: this.components,
      ...(fonts?.googleFonts?.length ? { googleFonts: fonts.googleFonts } : {}),
      ...(fonts?.customFonts?.length ? { customFonts: fonts.customFonts } : {}),
      includeRuntime: true,
      includeLiveWs: true,
    })
  }

  exportStandaloneHtml(
    frameId: string,
    opts?: {
      overrideHtml?: string
      fonts?: { googleFonts?: readonly string[]; customFonts?: readonly CustomFont[] }
      resolveAssetDataUri?: (rawUrl: string) => string | null
    },
  ): string | null {
    const entry = this.artifacts.get(frameId)
    const html = opts?.overrideHtml ?? entry?.html
    if (html === undefined) return null
    return renderStandaloneDocument({
      html,
      tokensCss: this.tokensCss,
      ...(this.sessionOverrideCss ? { sessionOverrideCss: this.sessionOverrideCss } : {}),
      components: this.components,
      ...(opts?.fonts?.googleFonts?.length ? { googleFonts: opts.fonts.googleFonts } : {}),
      ...(opts?.fonts?.customFonts?.length ? { customFonts: opts.fonts.customFonts } : {}),
      ...(opts?.resolveAssetDataUri ? { resolveAssetDataUri: opts.resolveAssetDataUri } : {}),
    })
  }

  async syncFontHeaderImmediate(headerBlock: string): Promise<{ tokensCss: string; changed: boolean }> {
    const baseCss = existsSync(this.tokensCssPath) ? readFileSync(this.tokensCssPath, 'utf8') : this.tokensCss
    const nextCss = syncFontHeaderBlock(baseCss, headerBlock)
    if (nextCss === baseCss && this.tokensCss === nextCss) {
      return { tokensCss: nextCss, changed: false }
    }
    this.tokensCss = nextCss
    const parsed = parseTokensCss(nextCss)
    this.tokens = parsed.tokens
    this.tokenThemes = parsed.tokenThemes
    if (nextCss.trim() || existsSync(this.tokensCssPath)) {
      await this.writeFileImmediate(this.tokensCssPath, nextCss)
    }
    return { tokensCss: nextCss, changed: true }
  }

  writeArtifactHtml(artifactId: string, nextHtml: string): DesignArtifact | undefined {
    const entry = this.artifacts.get(artifactId)
    if (!entry) return undefined
    if (entry.html === nextHtml) return entry.artifact
    this.writeFileSafe(entry.artifact.htmlPath, nextHtml)
    entry.html = nextHtml
    entry.artifact = { ...entry.artifact, sha256: sha256(nextHtml) }
    this.tokenUsageIndex.updateArtifact(artifactId, nextHtml)
    return entry.artifact
  }

  upsertArtifactHtml(artifactId: string, html: string): StoredArtifactEntry | null {
    if (!artifactId || artifactId.includes('/') || artifactId.includes('\\') || artifactId.includes('..')) {
      return null
    }
    const info = artifactBaseName(`${artifactId}.html`)
    if (!info || info.id !== artifactId) return null
    const htmlPath = path.join(this.artifactsDir, `${artifactId}.html`)
    this.writeFileSafe(htmlPath, html)
    return this.loadSingleArtifact(htmlPath, true)
  }

  upsertArtifactHtmlImmediate(
    artifactId: string,
    html: string,
  ): { entry: StoredArtifactEntry; flushPromise: Promise<void> } | null {
    if (!artifactId || artifactId.includes('/') || artifactId.includes('\\') || artifactId.includes('..')) {
      return null
    }
    const info = artifactBaseName(`${artifactId}.html`)
    if (!info || info.id !== artifactId) return null

    const htmlPath = path.join(this.artifactsDir, `${artifactId}.html`)
    const dataPath = path.join(this.artifactsDir, `${info.baseName}.data.yaml`)
    const hasData = existsSync(dataPath)
    let dataObj: Record<string, unknown> | undefined
    let finalHtml = html

    if (hasData) {
      const parsedYaml = parseDataYaml(readFileSync(dataPath, 'utf8'))
      for (const w of parsedYaml.warnings) this.emit({ type: 'warning', message: w })
      dataObj = parsedYaml.data
      const synced = syncDataToHtml(html, dataObj, { dataPath, htmlPath })
      for (const w of synced.warnings) this.emit({ type: 'warning', message: w })
      if (synced.changed) finalHtml = synced.html
    }

    const artifact: DesignArtifact = {
      id: info.id,
      name: info.baseName,
      projection: info.projection,
      htmlPath,
      ...(hasData ? { dataPath } : {}),
      sha256: sha256(finalHtml),
    }
    const entry: StoredArtifactEntry = { artifact, html: finalHtml, ...(dataObj ? { data: dataObj } : {}) }
    this.artifacts.set(artifact.id, entry)
    this.tokenUsageIndex.updateArtifact(artifact.id, finalHtml)
    const flushPromise = this.writeFileImmediate(htmlPath, finalHtml)
    return { entry, flushPromise }
  }

  patchArtifact(artifactId: string, op: DomPatchOp): DomPatchResult {
    const entry = this.artifacts.get(artifactId)
    if (!entry) {
      return {
        ok: false,
        disposition: 'REFUSED',
        reason: `Artifact "${artifactId}" not found.`,
        updatedFiles: [],
      }
    }

    const result = applyDomPatch({
      artifact: entry.artifact,
      html: entry.html,
      op,
      artifactsDir: this.artifactsDir,
      writeFile: this.writeFileSafe,
    })

    if (result.ok) {
      for (const updatedFile of result.updatedFiles) {
        const info = artifactBaseName(updatedFile)
        if (info && existsSync(updatedFile)) {
          this.loadSingleArtifact(updatedFile, false)
        } else if (dataYamlBaseName(updatedFile) === entry.artifact.name && existsSync(updatedFile)) {
          const parsedYaml = parseDataYaml(readFileSync(updatedFile, 'utf8'))
          for (const sibling of this.artifacts.values()) {
            if (sibling.artifact.name === entry.artifact.name) {
              sibling.artifact = { ...sibling.artifact, dataPath: updatedFile }
              sibling.data = parsedYaml.data
            }
          }
        }
      }
    }

    return result
  }

  patchArtifactImmediate(artifactId: string, op: DomPatchOp): { result: DomPatchResult; flushPromise: Promise<void> } {
    const entry = this.artifacts.get(artifactId)
    if (!entry) {
      return {
        result: {
          ok: false,
          disposition: 'REFUSED',
          reason: `Artifact "${artifactId}" not found.`,
          updatedFiles: [],
        },
        flushPromise: Promise.resolve(),
      }
    }

    const pendingWrites: Array<{ absPath: string; content: string }> = []
    const result = applyDomPatch({
      artifact: entry.artifact,
      html: entry.html,
      op,
      artifactsDir: this.artifactsDir,
      writeFile: (absPath, content) => {
        const resolved = path.resolve(absPath)
        this.recordSelfWrite(resolved, content)
        pendingWrites.push({ absPath: resolved, content })
      },
    })

    if (result.ok) {
      for (const written of pendingWrites) {
        this.reloadFromDiskFile(written.absPath, written.content)
      }
    }

    const flushPromise = Promise.all(
      pendingWrites.map((written) => flushFileToDisk(written.absPath, written.content)),
    ).then(() => undefined)
    return { result, flushPromise }
  }

  batchPatchArtifactImmediate(
    artifactId: string,
    operations: readonly BatchPatchOperation[],
  ): { result: BatchPatchResult; flushPromise: Promise<void> } {
    const entry = this.artifacts.get(artifactId)
    if (!entry) {
      return {
        result: {
          ok: false,
          disposition: 'REFUSED',
          appliedCount: 0,
          failedIndex: 0,
          reason: `Artifact "${artifactId}" not found.`,
          updatedFiles: [],
        },
        flushPromise: Promise.resolve(),
      }
    }

    const pendingWrites: Array<{ absPath: string; content: string }> = []
    const result = applyBatchDomPatch({
      artifact: entry.artifact,
      html: entry.html,
      operations,
      artifactsDir: this.artifactsDir,
      writeFile: (absPath, content) => {
        const resolved = path.resolve(absPath)
        this.recordSelfWrite(resolved, content)
        pendingWrites.push({ absPath: resolved, content })
      },
    })

    if (result.ok) {
      for (const written of pendingWrites) {
        this.reloadFromDiskFile(written.absPath, written.content)
      }
    }

    const flushPromise = Promise.all(
      pendingWrites.map((written) => flushFileToDisk(written.absPath, written.content)),
    ).then(() => undefined)
    return { result, flushPromise }
  }

  resolveMissingTokensBulkImmediate(replacements: Readonly<Record<string, string>>): {
    updatedFiles: string[]
    changedArtifacts: Array<{ artifactId: string; html: string }>
    flushPromise: Promise<void>
  } {
    const pendingWrites: Array<{ absPath: string; content: string }> = []
    const changedArtifacts: Array<{ artifactId: string; html: string }> = []
    const updatedFiles: string[] = []

    for (const entry of this.artifacts.values()) {
      const replaced = replaceMissingTokenRefsInHtml(entry.html, replacements)
      if (!replaced.changed) continue
      const resolved = path.resolve(entry.artifact.htmlPath)
      this.recordSelfWrite(resolved, replaced.html)
      entry.html = replaced.html
      entry.artifact = { ...entry.artifact, sha256: sha256(replaced.html) }
      this.tokenUsageIndex.updateArtifact(entry.artifact.id, replaced.html)
      pendingWrites.push({ absPath: resolved, content: replaced.html })
      changedArtifacts.push({ artifactId: entry.artifact.id, html: replaced.html })
      updatedFiles.push(resolved)
    }

    const flushPromise = Promise.all(
      pendingWrites.map((written) => flushFileToDisk(written.absPath, written.content)),
    ).then(() => undefined)

    return { updatedFiles, changedArtifacts, flushPromise }
  }

  reloadFromDiskFile(
    absPath: string,
    content: string | null,
  ): {
    kind: 'artifact' | 'tokens' | 'data' | 'component' | 'other'
    artifactId?: string
    componentTag?: string
    deleted?: boolean
  } {
    const resolved = path.resolve(absPath)
    if (resolved === path.resolve(this.tokensCssPath)) {
      this.tokensCss = content ?? ''
      if (content === null) {
        this.tokens = []
        this.tokenThemes = []
      } else {
        const parsed = parseTokensCss(content)
        this.tokens = parsed.tokens
        this.tokenThemes = parsed.tokenThemes
      }
      return { kind: 'tokens', ...(content === null ? { deleted: true } : {}) }
    }

    if (resolved === path.resolve(this.designMdPath)) {
      this.designRules = content ?? ''
      return { kind: 'other', ...(content === null ? { deleted: true } : {}) }
    }

    if (path.dirname(resolved) === path.resolve(this.componentsDir)) {
      const filename = path.basename(resolved)
      if (filename.toLowerCase().endsWith('.html')) {
        const tag = filename.slice(0, -'.html'.length).toLowerCase()
        if (content === null) this.components.delete(tag)
        else this.components.set(tag, content)
        return { kind: 'component', componentTag: tag, ...(content === null ? { deleted: true } : {}) }
      }
      return { kind: 'other', ...(content === null ? { deleted: true } : {}) }
    }

    if (path.dirname(resolved) === path.resolve(this.artifactsDir)) {
      const yamlBase = dataYamlBaseName(resolved)
      if (yamlBase) {
        if (content === null) {
          for (const sibling of this.artifacts.values()) {
            if (sibling.artifact.name !== yamlBase) continue
            const { dataPath: _removed, ...rest } = sibling.artifact
            sibling.artifact = rest
            delete sibling.data
          }
          return { kind: 'data', deleted: true }
        }
        const parsedYaml = parseDataYaml(content)
        for (const sibling of this.artifacts.values()) {
          if (sibling.artifact.name !== yamlBase) continue
          sibling.artifact = { ...sibling.artifact, dataPath: resolved }
          sibling.data = parsedYaml.data
        }
        return { kind: 'data' }
      }

      const info = artifactBaseName(resolved)
      if (info) {
        if (content === null) {
          this.artifacts.delete(info.id)
          this.tokenUsageIndex.deleteArtifact(info.id)
          return { kind: 'artifact', artifactId: info.id, deleted: true }
        }
        const dataPath = path.join(this.artifactsDir, `${info.baseName}.data.yaml`)
        const existingData = existsSync(dataPath) ? parseDataYaml(readFileSync(dataPath, 'utf8')).data : undefined
        const artifact: DesignArtifact = {
          id: info.id,
          name: info.baseName,
          projection: info.projection,
          htmlPath: resolved,
          ...(existsSync(dataPath) ? { dataPath } : {}),
          sha256: sha256(content),
        }
        this.artifacts.set(artifact.id, {
          artifact,
          html: content,
          ...(existingData ? { data: existingData } : {}),
        })
        this.tokenUsageIndex.updateArtifact(artifact.id, content)
        return { kind: 'artifact', artifactId: info.id }
      }
    }

    return { kind: 'other', ...(content === null ? { deleted: true } : {}) }
  }

  lintArtifact(artifactId: string, overrideHtml?: string): TokenLintResult | null {
    const entry = this.artifacts.get(artifactId)
    const html = overrideHtml ?? entry?.html
    if (html === undefined) return null
    const artifact = entry?.artifact ?? {
      id: artifactId,
      name: artifactId,
      projection: artifactId.endsWith('.scratchpad') ? ('scratchpad' as const) : ('web' as const),
    }
    return checkTokens(artifact, html, this.tokensCss)
  }

  /** Patch a token declaration in memory without writing to disk yet. */
  stageToken(
    name: string,
    value: string,
    theme?: string,
  ): { tokens: DesignToken[]; tokenThemes: string[]; tokensCss: string } {
    const nextCss = patchTokenInCss(this.tokensCss, name, value, theme)
    this.tokensCss = nextCss
    const parsed = parseTokensCss(nextCss)
    this.tokens = parsed.tokens
    this.tokenThemes = parsed.tokenThemes
    return { tokens: this.tokens, tokenThemes: this.tokenThemes, tokensCss: nextCss }
  }

  stageDeleteToken(name: string): { tokens: DesignToken[]; tokenThemes: string[]; tokensCss: string } {
    const nextCss = removeTokenFromCss(this.tokensCss, name)
    this.tokensCss = nextCss
    const parsed = parseTokensCss(nextCss)
    this.tokens = parsed.tokens
    this.tokenThemes = parsed.tokenThemes
    return { tokens: this.tokens, tokenThemes: this.tokenThemes, tokensCss: nextCss }
  }

  stageRenameToken(
    oldName: string,
    newName: string,
  ): { tokens: DesignToken[]; tokenThemes: string[]; tokensCss: string } {
    const nextCss = renameTokenInCss(this.tokensCss, oldName, newName)
    this.tokensCss = nextCss
    const parsed = parseTokensCss(nextCss)
    this.tokens = parsed.tokens
    this.tokenThemes = parsed.tokenThemes
    return { tokens: this.tokens, tokenThemes: this.tokenThemes, tokensCss: nextCss }
  }

  updateToken(name: string, value: string, theme?: string): { tokens: DesignToken[]; tokenThemes: string[] } {
    const staged = this.stageToken(name, value, theme)
    this.writeFileSafe(this.tokensCssPath, staged.tokensCss)
    return { tokens: staged.tokens, tokenThemes: staged.tokenThemes }
  }

  updateTokenImmediate(
    name: string,
    value: string,
    theme?: string,
  ): { tokens: DesignToken[]; tokenThemes: string[]; tokensCss: string; flushPromise: Promise<void> } {
    const staged = this.stageToken(name, value, theme)
    const flushPromise = this.writeFileImmediate(this.tokensCssPath, staged.tokensCss)
    return { tokens: staged.tokens, tokenThemes: staged.tokenThemes, tokensCss: staged.tokensCss, flushPromise }
  }

  startWatch(): void {
    this.closed = false
    if (this.watchers.length > 0) return

    const watchDir = (dir: string, handler: (filename: string) => void): void => {
      if (!existsSync(dir)) return
      try {
        const watcher = watch(dir, (_eventType, filename) => {
          if (this.closed || typeof filename !== 'string' || !filename) return
          const key = path.resolve(dir, filename)
          const existingTimer = this.debounceTimers.get(key)
          if (existingTimer) clearTimeout(existingTimer)
          const timer = setTimeout(() => {
            this.debounceTimers.delete(key)
            if (this.closed) return
            handler(filename)
          }, WATCH_DEBOUNCE_MS)
          if (typeof timer.unref === 'function') timer.unref()
          this.debounceTimers.set(key, timer)
        })
        this.watchers.push(watcher)
      } catch {
        /* directory might not be watchable in constrained test envs */
      }
    }

    watchDir(this.designDir, (filename) => {
      const absPath = path.join(this.designDir, filename)
      if (filename === 'tokens.css') {
        if (!existsSync(absPath)) {
          if (this.isSelfDelete(absPath)) return
          this.tokensCss = ''
          this.tokens = []
          this.tokenThemes = []
          this.emit({
            type: 'tokens:updated',
            tokens: this.tokens,
            tokenThemes: this.tokenThemes,
            tokensCss: this.tokensCss,
          })
          return
        }
        const content = readFileSync(absPath, 'utf8')
        if (this.isSelfWrite(absPath, content)) return
        this.tokensCss = content
        const parsed = parseTokensCss(content)
        this.tokens = parsed.tokens
        this.tokenThemes = parsed.tokenThemes
        this.emit({
          type: 'tokens:updated',
          tokens: this.tokens,
          tokenThemes: this.tokenThemes,
          tokensCss: this.tokensCss,
        })
      } else if (filename === 'DESIGN.md') {
        if (!existsSync(absPath)) {
          if (this.isSelfDelete(absPath)) return
          this.designRules = ''
          return
        }
        const content = readFileSync(absPath, 'utf8')
        if (this.isSelfWrite(absPath, content)) return
        this.designRules = content
      }
    })

    watchDir(this.componentsDir, (filename) => {
      if (!filename.toLowerCase().endsWith('.html')) return
      const absPath = path.join(this.componentsDir, filename)
      const tag = filename.slice(0, -'.html'.length).toLowerCase()
      if (!existsSync(absPath)) {
        if (this.isSelfDelete(absPath)) return
        this.components.delete(tag)
        this.emit({ type: 'components:updated', tag })
        return
      }
      const content = readFileSync(absPath, 'utf8')
      if (this.isSelfWrite(absPath, content)) return
      this.components.set(tag, content)
      this.emit({ type: 'components:updated', tag })
      const affectedTags = this.componentDependencyClosure(tag)
      for (const entry of this.artifacts.values()) {
        const lowerHtml = entry.html.toLowerCase()
        if (
          [...affectedTags].some(
            (dep) =>
              lowerHtml.includes(`<${dep}`) ||
              lowerHtml.includes(`component="${dep}"`) ||
              lowerHtml.includes(`component='${dep}'`) ||
              lowerHtml.includes(`data-rosco-instance="${dep}"`),
          )
        ) {
          this.emit({ type: 'artifact:upserted', artifact: entry.artifact, html: entry.html })
        }
      }
    })

    watchDir(this.artifactsDir, (filename) => {
      const absPath = path.join(this.artifactsDir, filename)
      const yamlBase = dataYamlBaseName(filename)
      if (yamlBase) {
        this.handleDataYamlChange(yamlBase, absPath)
        return
      }

      const htmlInfo = artifactBaseName(filename)
      if (htmlInfo) {
        this.handleHtmlChange(htmlInfo.id, absPath)
      }
    })
  }

  private handleDataYamlChange(baseName: string, dataPath: string): void {
    if (!existsSync(dataPath)) {
      if (this.isSelfDelete(dataPath)) return
      const msg = `Data file ${path.basename(dataPath)} was deleted; preserving inline HTML fallback.`
      this.emit({ type: 'warning', message: msg })
      for (const entry of this.artifacts.values()) {
        if (entry.artifact.name !== baseName) continue
        const { dataPath: _removed, ...rest } = entry.artifact
        entry.artifact = rest
        delete entry.data
        this.emit({ type: 'artifact:upserted', artifact: entry.artifact, html: entry.html })
      }
      return
    }

    const yamlText = readFileSync(dataPath, 'utf8')
    if (this.isSelfWrite(dataPath, yamlText)) return

    const parsedYaml = parseDataYaml(yamlText)
    for (const w of parsedYaml.warnings) this.emit({ type: 'warning', message: w })

    if (!existsSync(this.artifactsDir)) return
    const entries = readdirSync(this.artifactsDir, { withFileTypes: true })
    for (const fileEntry of entries) {
      if (!fileEntry.isFile()) continue
      const info = artifactBaseName(fileEntry.name)
      if (!info || info.baseName !== baseName) continue
      const htmlPath = path.join(this.artifactsDir, fileEntry.name)
      const currentHtml = readFileSync(htmlPath, 'utf8')
      const synced = syncDataToHtml(currentHtml, parsedYaml.data, { dataPath, htmlPath })
      for (const w of synced.warnings) this.emit({ type: 'warning', message: w })

      const finalHtml = synced.changed ? synced.html : currentHtml
      if (synced.changed) {
        this.writeFileSafe(htmlPath, finalHtml)
      }

      const artifact: DesignArtifact = {
        id: info.id,
        name: info.baseName,
        projection: info.projection,
        htmlPath,
        dataPath,
        sha256: sha256(finalHtml),
      }
      this.artifacts.set(artifact.id, { artifact, html: finalHtml, data: parsedYaml.data })
      this.emit({ type: 'artifact:upserted', artifact, html: finalHtml })
    }
  }

  private handleHtmlChange(artifactId: string, htmlPath: string): void {
    if (!existsSync(htmlPath)) {
      if (this.isSelfDelete(htmlPath)) return
      if (this.artifacts.delete(artifactId)) {
        this.tokenUsageIndex.deleteArtifact(artifactId)
        this.emit({ type: 'artifact:deleted', artifactId })
      }
      return
    }

    const diskHtml = readFileSync(htmlPath, 'utf8')
    if (this.isSelfWrite(htmlPath, diskHtml)) return

    const entry = this.loadSingleArtifact(htmlPath, true)
    if (entry) {
      this.emit({ type: 'artifact:upserted', artifact: entry.artifact, html: entry.html })
    }
  }

  close(): void {
    this.closed = true
    for (const timer of this.debounceTimers.values()) {
      clearTimeout(timer)
    }
    this.debounceTimers.clear()
    for (const watcher of this.watchers) {
      try {
        watcher.close()
      } catch {
        /* ignore close errors */
      }
    }
    this.watchers = []
    this.listeners.clear()
    this.lastWrittenHash.clear()
    this.deletedPaths.clear()
    this.artifacts.clear()
    this.tokenUsageIndex.clear()
    this.components.clear()
    this.tokens = []
    this.baseTokens = []
    this.sessionOverrideCss = ''
    this.tokenThemes = []
    this.tokensCss = ''
    this.designRules = ''
  }
}
