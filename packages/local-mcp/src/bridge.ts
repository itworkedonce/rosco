import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'
import * as parse5 from 'parse5'
import type { DefaultTreeAdapterTypes } from 'parse5'
import puppeteer, { type Browser, type Page } from 'puppeteer-core'
import { stringify as yamlStringify } from 'yaml'
import {
  AiUndoRingBuffer,
  DesignEngine,
  applyBatchDomPatch,
  artifactBaseName,
  checkTokens,
  findSiblingHtmlFiles,
  flushFileToDisk,
  inferTokenType,
  isLeafTextElement,
  renderPreviewDocument,
  suggestTokenHints,
  toTokenDeltaSummary,
  validateDataFieldPath,
  type TokenLintResult,
} from '../../design-engine/src/index.ts'
import {
  DEFAULT_ARTBOARD_HEIGHT,
  DEFAULT_ARTBOARD_WIDTH,
  LayoutStore,
  computeArrangedPositions,
  computeAutoPlacement,
  type ArrangeArtifactsInput,
} from '../../../server/layoutStore.ts'
import { PluginHost, compilePluginCodeInMemory } from '../../../server/pluginHost.ts'
import { deleteUiTheme, readUiTheme, writeUiTheme } from '../../../server/uiThemeStore.ts'
import type {
  AiUndoState,
  PluginCompileDiagnostic,
  PluginConfig,
  PluginSummary,
  TokenDiffReport,
} from '../../../shared/types.ts'
import {
  clampScreenshotDelayMs,
  type BatchPatchOperation,
  type BatchPatchResult,
  type CaptureScreenshotOptions,
  type ComputedBoundsNode,
  type ComputedBoundsResult,
  type DesignArtifact,
  type DomPatchOp,
  type DomPatchResult,
  type RoscoRuntimeInfo,
  type LayoutInspectionReport,
  type LayoutIssue,
  type MutationDiagnostics,
  type ProjectionKind,
  type TokenHint,
} from '../../local-contracts/src/index.ts'
import {
  isThemeName,
  isTokenName,
  normalizeTokenName,
  normalizeTokenValue,
  themesOf,
  tokensNamed,
  tokensUsedBy,
  type DesignToken,
  type TokenType,
} from '../../../shared/designTokens.ts'

const RUNTIME_FILENAME = '.rosco-runtime.json'
const HEALTH_TIMEOUT_MS = 400
const DISCOVERY_TTL_MS = 500
const SAFE_ARTIFACT_ID_RE = /^[a-z0-9][a-z0-9._-]*$/
const SAFE_FAMILY_NAME_RE = /^[a-z0-9][a-z0-9_-]*$/
const ASTRO_FRONTMATTER_RE = /^\s*---\s*\r?\n[\s\S]*?\r?\n---(?:\s|$)/
const FORBIDDEN_ATTRS = new Set(['data-bind', 'data-loop', 'shadowrootmode'])
const TOKEN_STYLE_BLOCK_RE = /<style\b[^>]*\bdata-rosco-tokens\b[^>]*>[\s\S]*?<\/style>/gi
const TOKEN_VAR_RE = /var\(\s*(--[a-zA-Z0-9_-]+)\s*[,)]/g

export interface RuntimeDiscovery {
  mode: 'live' | 'headless'
  workspaceRoot: string
  runtime: RoscoRuntimeInfo | null
}

export interface LiveSelectionNode {
  frameId: string
  selector?: string
  nodeId?: string
  tag?: string
  field?: string
}

export interface LiveSelectionState {
  frameId: string | null
  frameIds: string[]
  nodes: LiveSelectionNode[]
  updatedAt: number
}

export interface ReadArtifactResult {
  artifact: DesignArtifact
  html: string
  data?: Record<string, unknown>
  tokenSummary: {
    total: number
    themes: string[]
    referencedTokens: string[]
  }
}

export interface WriteHtmlResult {
  ok: true
  mode: 'live' | 'headless'
  artifact: DesignArtifact
  lint: TokenLintResult
  diagnostics?: MutationDiagnostics
}

export interface DeleteArtifactResult {
  ok: true
  mode: 'live' | 'headless'
  deletedId: string
  deletedPath?: string
}

export interface ArrangeArtifactsResult {
  ok: true
  mode: 'live' | 'headless'
  layoutMode: ArrangeArtifactsInput['mode']
  movedCount: number
  frames: Array<{ id: string; x: number; y: number }>
}

export interface PromoteToArtifactParams {
  sourceId?: string
  name?: string
  projections?: Array<'web' | 'slides' | 'spec'>
  data?: Record<string, unknown>
  htmlByProjection?: Partial<Record<'web' | 'slides' | 'spec', string>>
  intent?: string
}

export interface PromoteToArtifactResult {
  name: string
  mode: 'live' | 'headless'
  dataPath?: string
  artifacts: DesignArtifact[]
  updatedFiles: string[]
  lintReports: Array<{ artifactId: string } & TokenLintResult>
  diagnostics?: MutationDiagnostics
}

export interface QueryTokensParams {
  type?: TokenType
  theme?: string
  query?: string
}

export interface QueryTokensResult {
  mode: 'live' | 'headless'
  total: number
  count: number
  themes: string[]
  tokens: DesignToken[]
}

export interface UpdateTokenParams {
  name: string
  value: string
  theme?: string
  type?: TokenType
  description?: string
  intent?: string
}

export interface UpdateTokenResult {
  ok: true
  mode: 'live' | 'headless'
  name: string
  value: string
  theme?: string
  tokens: DesignToken[]
  tokenThemes: string[]
  diagnostics?: MutationDiagnostics
}

export interface DesignRulesResult {
  path: string
  content: string
  durationMs: number
}

export interface SelectionResult extends LiveSelectionState {
  mode: 'live' | 'headless'
  connected: boolean
}

export type ScreenshotOptions = CaptureScreenshotOptions

export interface ScreenshotResult {
  artifactId: string
  mimeType: 'image/png'
  width: number
  height: number
  byteLength: number
  delayMs: number
  base64: string
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isElementNode(node: DefaultTreeAdapterTypes.Node): node is DefaultTreeAdapterTypes.Element {
  return 'tagName' in node
}

function isTextNode(node: DefaultTreeAdapterTypes.Node): node is DefaultTreeAdapterTypes.TextNode {
  return node.nodeName === '#text' && 'value' in node
}

export function findWorkspaceRoot(startDir?: string): string {
  let current = path.resolve(startDir ?? process.cwd())
  for (;;) {
    if (existsSync(path.join(current, 'design-system'))) {
      return current
    }
    const parent = path.dirname(current)
    if (parent === current) break
    current = parent
  }
  return path.resolve(startDir ?? process.cwd())
}

function findRuntimeFile(startDir?: string): string | null {
  let current = path.resolve(startDir ?? process.cwd())
  for (;;) {
    const candidate = path.join(current, RUNTIME_FILENAME)
    if (existsSync(candidate)) {
      return candidate
    }
    const parent = path.dirname(current)
    if (parent === current) break
    current = parent
  }
  return null
}

function parseRuntimeInfo(raw: unknown): RoscoRuntimeInfo | null {
  if (!isPlainObject(raw)) return null
  if (
    typeof raw.workspaceRoot !== 'string' ||
    !raw.workspaceRoot ||
    typeof raw.port !== 'number' ||
    !Number.isFinite(raw.port) ||
    raw.port <= 0 ||
    typeof raw.wsUrl !== 'string' ||
    typeof raw.previewBaseUrl !== 'string' ||
    typeof raw.pid !== 'number' ||
    typeof raw.startedAt !== 'string'
  ) {
    return null
  }
  return {
    workspaceRoot: raw.workspaceRoot,
    port: raw.port,
    wsUrl: raw.wsUrl,
    previewBaseUrl: raw.previewBaseUrl,
    pid: raw.pid,
    startedAt: raw.startedAt,
  }
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (err: unknown) {
    return typeof err === 'object' && err !== null && 'code' in err && err.code === 'EPERM'
  }
}

export async function discoverRuntime(startDir?: string): Promise<RuntimeDiscovery> {
  const fallbackRoot = findWorkspaceRoot(startDir)
  const runtimePath = findRuntimeFile(startDir)
  if (!runtimePath) {
    return { mode: 'headless', workspaceRoot: fallbackRoot, runtime: null }
  }

  let parsed: RoscoRuntimeInfo | null = null
  try {
    const raw = JSON.parse(readFileSync(runtimePath, 'utf8')) as unknown
    parsed = parseRuntimeInfo(raw)
  } catch {
    parsed = null
  }
  if (!parsed || !isPidAlive(parsed.pid)) {
    return { mode: 'headless', workspaceRoot: fallbackRoot, runtime: null }
  }

  try {
    const res = await fetch(`http://127.0.0.1:${parsed.port}/healthz`, {
      signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),
    })
    if (res.ok) {
      const data = (await res.json()) as unknown
      if (isPlainObject(data) && data.ok === true) {
        return {
          mode: 'live',
          workspaceRoot: existsSync(parsed.workspaceRoot) ? parsed.workspaceRoot : fallbackRoot,
          runtime: parsed,
        }
      }
    }
  } catch {
    /* server unreachable: fall back cleanly to headless disk mode */
  }

  return {
    mode: 'headless',
    workspaceRoot: existsSync(path.join(parsed.workspaceRoot, 'design-system')) ? parsed.workspaceRoot : fallbackRoot,
    runtime: null,
  }
}

export function validateArtifactId(artifactId: string): string {
  const trimmed = artifactId.trim()
  if (
    !trimmed ||
    !SAFE_ARTIFACT_ID_RE.test(trimmed) ||
    trimmed.includes('..') ||
    trimmed.includes('/') ||
    trimmed.includes('\\')
  ) {
    throw new Error(
      `Invalid artifactId "${artifactId}". Use lowercase letters, numbers, dots, underscores, or hyphens (e.g. "pricing.web").`,
    )
  }
  const info = artifactBaseName(`${trimmed}.html`)
  if (!info || info.id !== trimmed) {
    throw new Error(`Invalid artifactId "${artifactId}": unrecognized artifact filename format.`)
  }
  return trimmed
}

function validateFamilyName(name: string): string {
  const trimmed = name.trim()
  if (!trimmed || !SAFE_FAMILY_NAME_RE.test(trimmed)) {
    throw new Error(
      `Invalid artifact family name "${name}". Use lowercase letters, numbers, underscores, or hyphens (e.g. "pricing-card").`,
    )
  }
  return trimmed
}

export function validateDataMap(data: unknown, currentPath = ''): asserts data is Record<string, unknown> {
  if (!isPlainObject(data)) {
    throw new Error(
      currentPath
        ? `Invalid data at "${currentPath}": expected a YAML mapping object.`
        : 'Invalid data: root of .data.yaml must be a keyed mapping object.',
    )
  }
  for (const [key, value] of Object.entries(data)) {
    if (/^\d+$/.test(key)) {
      const fullPath = currentPath ? `${currentPath}.${key}` : key
      throw new Error(
        `Invalid data key "${fullPath}": numeric array indices/keys are forbidden. Use stable map keys instead.`,
      )
    }
    const nextPath = currentPath ? `${currentPath}.${key}` : key
    if (Array.isArray(value)) {
      throw new Error(
        `Invalid data at "${nextPath}": arrays are forbidden in .data.yaml. Use a keyed mapping object instead.`,
      )
    }
    if (isPlainObject(value)) {
      validateDataMap(value, nextPath)
    } else if (
      value !== null &&
      value !== undefined &&
      typeof value !== 'string' &&
      typeof value !== 'number' &&
      typeof value !== 'boolean'
    ) {
      throw new Error(`Invalid data value at "${nextPath}": expected string, number, boolean, null, or mapping.`)
    }
  }
}

export function validateHtmlGuardrails(html: string): void {
  if (ASTRO_FRONTMATTER_RE.test(html)) {
    throw new Error('Rejected HTML: .astro frontmatter ("--- ... ---") is forbidden. Author pure HTML5.')
  }

  const doc = parse5.parse(html)
  const walk = (parent: DefaultTreeAdapterTypes.ParentNode): void => {
    for (const child of parent.childNodes) {
      if (isTextNode(child)) {
        if (child.value.includes('{{')) {
          throw new Error('Rejected HTML: Mustache "{{...}}" template interpolation is forbidden.')
        }
        continue
      }
      if (!isElementNode(child)) continue

      const tag = child.tagName.toLowerCase()
      for (const attr of child.attrs) {
        const lower = attr.name.toLowerCase()
        if (FORBIDDEN_ATTRS.has(lower)) {
          throw new Error(`Rejected HTML: forbidden attribute "${attr.name}" on <${tag}>.`)
        }
        if (attr.value.includes('{{')) {
          throw new Error(`Rejected HTML: Mustache "{{...}}" interpolation is forbidden in "${attr.name}".`)
        }
        if (lower === 'data-field') {
          const check = validateDataFieldPath(attr.value)
          if (!check.ok) {
            throw new Error(`Rejected HTML: ${check.warning}`)
          }
          if (tag !== 'img' && tag !== 'a' && !isLeafTextElement(child)) {
            throw new Error(
              `Rejected HTML: text-bound data-field="${attr.value}" on <${tag}> must be a leaf element with no child HTML tags.`,
            )
          }
        }
      }

      walk(child)
    }
  }
  walk(doc)
}

function collectReferencedTokens(html: string, tokens: readonly DesignToken[]): string[] {
  const cleaned = html.replace(TOKEN_STYLE_BLOCK_RE, '')
  const direct = new Set<string>()
  TOKEN_VAR_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = TOKEN_VAR_RE.exec(cleaned)) !== null) {
    direct.add(match[1]!)
  }
  for (const t of tokensUsedBy(html, tokens)) {
    direct.add(t.name)
  }
  return [...direct].sort()
}

function buildStarterProjectionHtml(name: string, projection: ProjectionKind, data?: Record<string, unknown>): string {
  const titleText = `${name} (${projection})`
  const leafEntries: Array<[string, string]> = []
  if (data) {
    const collectLeaves = (obj: Record<string, unknown>, prefix: string): void => {
      for (const [key, val] of Object.entries(obj)) {
        const fieldPath = prefix ? `${prefix}.${key}` : key
        if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') {
          leafEntries.push([fieldPath, String(val)])
        } else if (isPlainObject(val)) {
          collectLeaves(val, fieldPath)
        }
      }
    }
    collectLeaves(data, '')
  }

  const bodyLines =
    leafEntries.length > 0
      ? leafEntries.map(([fieldPath, val], index) => {
          const tag = index === 0 ? 'h1' : 'p'
          return `      <${tag} data-field="${fieldPath}">${escapeHtml(val)}</${tag}>`
        })
      : [`      <h1>${escapeHtml(titleText)}</h1>`]

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${escapeHtml(titleText)}</title>
    <link rel="stylesheet" href="../tokens.css" />
    <style>
      body {
        margin: 0;
        min-height: 100vh;
        display: grid;
        place-items: center;
        padding: var(--space-6);
        background-color: var(--color-bg);
        color: var(--color-text);
        font-family: var(--font-sans);
      }
      .surface {
        display: flex;
        flex-direction: column;
        gap: var(--space-3);
        padding: var(--space-6);
        background-color: var(--color-surface);
        border: 1px solid var(--color-border);
        border-radius: var(--radius-lg);
      }
    </style>
  </head>
  <body>
    <main class="surface">
${bodyLines.join('\n')}
    </main>
  </body>
</html>
`
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

function listVersionedSubdirs(baseDir: string, prefix: string): string[] {
  if (!existsSync(baseDir)) return []
  return readdirSync(baseDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name.startsWith(prefix))
    .map((entry) => entry.name)
    .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
}

export function findChromiumExecutable(): string | null {
  const envCandidates = [process.env.CHROME_PATH, process.env.PUPPETEER_EXECUTABLE_PATH]
  for (const candidate of envCandidates) {
    if (candidate && existsSync(candidate)) return candidate
  }

  const systemCandidates = [
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ]
  for (const candidate of systemCandidates) {
    if (existsSync(candidate)) return candidate
  }

  const home = homedir()
  const playwrightRoot = path.join(home, '.cache', 'ms-playwright')
  for (const dir of listVersionedSubdirs(playwrightRoot, 'chromium-')) {
    const candidate = path.join(playwrightRoot, dir, 'chrome-linux64', 'chrome')
    if (existsSync(candidate)) return candidate
  }
  for (const dir of listVersionedSubdirs(playwrightRoot, 'chromium_headless_shell-')) {
    const candidate = path.join(playwrightRoot, dir, 'chrome-headless-shell-linux64', 'chrome-headless-shell')
    if (existsSync(candidate)) return candidate
  }

  const puppeteerChromeRoot = path.join(home, '.cache', 'puppeteer', 'chrome')
  for (const dir of listVersionedSubdirs(puppeteerChromeRoot, '')) {
    const candidate = path.join(puppeteerChromeRoot, dir, 'chrome-linux64', 'chrome')
    if (existsSync(candidate)) return candidate
  }

  return null
}

export class LocalMcpBridge {
  readonly startDir: string
  readonly workspaceRoot: string
  private engine: DesignEngine | null = null
  private layoutStore: LayoutStore | null = null
  private pluginHost: PluginHost | null = null
  private pluginHostRoot = ''
  private aiUndo = new AiUndoRingBuffer(20)
  private cachedDiscovery: { value: RuntimeDiscovery; at: number } | null = null
  private browserPromise: Promise<Browser> | null = null
  private browserUserDataDir: string | null = null

  constructor(startDir?: string) {
    this.startDir = path.resolve(startDir ?? process.cwd())
    this.workspaceRoot = findWorkspaceRoot(this.startDir)
  }

  private getEngine(workspaceRoot?: string): DesignEngine {
    const targetRoot = workspaceRoot ?? this.workspaceRoot
    if (!this.engine || this.engine.workspaceRoot !== path.resolve(targetRoot)) {
      this.engine?.close()
      this.engine = new DesignEngine(targetRoot)
    }
    return this.engine
  }

  private getLayoutStore(workspaceRoot?: string): LayoutStore {
    const targetRoot = path.resolve(workspaceRoot ?? this.workspaceRoot)
    if (!this.layoutStore || this.layoutStore.workspaceRoot !== targetRoot) {
      this.layoutStore?.close()
      this.layoutStore = new LayoutStore(targetRoot)
    } else {
      this.layoutStore.reloadFromDisk()
    }
    return this.layoutStore
  }

  private getPluginHost(workspaceRoot?: string): PluginHost {
    const targetRoot = path.resolve(workspaceRoot ?? this.workspaceRoot)
    if (!this.pluginHost || this.pluginHostRoot !== targetRoot) {
      this.pluginHost = new PluginHost(targetRoot)
      this.pluginHostRoot = targetRoot
    }
    return this.pluginHost
  }

  async resolveRuntime(forceRefresh = false): Promise<RuntimeDiscovery> {
    const now = Date.now()
    if (!forceRefresh && this.cachedDiscovery && now - this.cachedDiscovery.at < DISCOVERY_TTL_MS) {
      return this.cachedDiscovery.value
    }
    const discovery = await discoverRuntime(this.startDir)
    this.cachedDiscovery = { value: discovery, at: now }
    return discovery
  }

  private async fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
    const res = await fetch(url, {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        ...(init?.headers ?? {}),
      },
      signal: AbortSignal.timeout(5000),
    })
    const text = await res.text()
    let parsed: unknown = null
    try {
      parsed = text ? (JSON.parse(text) as unknown) : null
    } catch {
      parsed = null
    }
    if (!res.ok) {
      const msg =
        isPlainObject(parsed) && typeof parsed.error === 'string'
          ? parsed.error
          : `HTTP ${res.status} from ${url}${text ? `: ${text.slice(0, 200)}` : ''}`
      throw new Error(msg)
    }
    return parsed as T
  }

  async listArtifacts(): Promise<{
    mode: 'live' | 'headless'
    workspaceRoot: string
    artifacts: DesignArtifact[]
  }> {
    const discovery = await this.resolveRuntime()
    if (discovery.mode === 'live' && discovery.runtime) {
      const artifacts = await this.fetchJson<DesignArtifact[]>(
        `http://127.0.0.1:${discovery.runtime.port}/api/artifacts`,
      )
      return { mode: 'live', workspaceRoot: discovery.workspaceRoot, artifacts }
    }
    const engine = this.getEngine(discovery.workspaceRoot)
    engine.ensureLoaded()
    const layoutStore = this.getLayoutStore(engine.workspaceRoot)
    const rawArtifacts = engine.listArtifacts()
    const placed = layoutStore.reconcileArtifacts(
      rawArtifacts.map((a) => ({ id: a.id })),
      false,
    )
    const byId = new Map(placed.map((p) => [p.id, p]))
    return {
      mode: 'headless',
      workspaceRoot: engine.workspaceRoot,
      artifacts: rawArtifacts.map((a) => {
        const box = byId.get(a.id)
        return {
          ...a,
          x: box?.x ?? 0,
          y: box?.y ?? 0,
          width: box?.width ?? DEFAULT_ARTBOARD_WIDTH,
          height: box?.height ?? DEFAULT_ARTBOARD_HEIGHT,
        }
      }),
    }
  }

  async readArtifact(id: string): Promise<ReadArtifactResult> {
    const safeId = validateArtifactId(id)
    const discovery = await this.resolveRuntime()
    if (discovery.mode === 'live' && discovery.runtime) {
      const details = await this.fetchJson<{
        artifact: DesignArtifact
        html: string
        data?: Record<string, unknown>
        tokens: DesignToken[]
        tokenThemes: string[]
      }>(`http://127.0.0.1:${discovery.runtime.port}/api/artifacts/${encodeURIComponent(safeId)}`)
      return {
        artifact: details.artifact,
        html: details.html,
        ...(details.data ? { data: details.data } : {}),
        tokenSummary: {
          total: details.tokens.length,
          themes: details.tokenThemes,
          referencedTokens: collectReferencedTokens(details.html, details.tokens),
        },
      }
    }

    const engine = this.getEngine(discovery.workspaceRoot)
    engine.ensureLoaded()
    const entry = engine.getArtifactEntry(safeId)
    if (!entry) {
      throw new Error(`Artifact "${safeId}" not found.`)
    }
    const tokens = engine.getTokens()
    return {
      artifact: entry.artifact,
      html: entry.html,
      ...(entry.data ? { data: entry.data } : {}),
      tokenSummary: {
        total: tokens.length,
        themes: engine.getTokenThemes(),
        referencedTokens: collectReferencedTokens(entry.html, tokens),
      },
    }
  }

  private async buildDiagnostics(
    discovery: RuntimeDiscovery,
    hints: TokenHint[],
    lintIssueCount?: number,
  ): Promise<MutationDiagnostics> {
    let tokenDelta: MutationDiagnostics['tokenDelta']
    try {
      if (discovery.mode === 'live' && discovery.runtime) {
        const diff = await this.fetchJson<TokenDiffReport>(`http://127.0.0.1:${discovery.runtime.port}/api/tokens/diff`)
        tokenDelta = toTokenDeltaSummary(diff)
      } else {
        const engine = this.getEngine(discovery.workspaceRoot)
        tokenDelta = toTokenDeltaSummary(engine.getTokenDiff())
      }
    } catch {
      /* optional diagnostic metadata */
    }
    return {
      ...(hints.length > 0 ? { tokenHints: hints } : {}),
      ...(tokenDelta ? { tokenDelta } : {}),
      ...(lintIssueCount !== undefined ? { lintIssueCount } : {}),
    }
  }

  private readActiveTokens(discovery: RuntimeDiscovery): DesignToken[] {
    if (this.engine && this.engine.workspaceRoot === path.resolve(discovery.workspaceRoot)) {
      return this.engine.getTokens()
    }
    const engine = this.getEngine(discovery.workspaceRoot)
    return engine.getTokens()
  }

  async writeHtml(
    artifactId: string,
    html: string,
    intent?: string,
    size?: { width?: number; height?: number },
  ): Promise<WriteHtmlResult> {
    const safeId = validateArtifactId(artifactId)
    validateHtmlGuardrails(html)

    const discovery = await this.resolveRuntime()
    if (discovery.mode === 'live' && discovery.runtime) {
      const res = await this.fetchJson<{ ok: boolean; artifact: DesignArtifact }>(
        `http://127.0.0.1:${discovery.runtime.port}/api/artifacts/${encodeURIComponent(safeId)}`,
        {
          method: 'PUT',
          body: JSON.stringify({
            html,
            ...(intent ? { intent } : {}),
            ...(size?.width ? { width: size.width } : {}),
            ...(size?.height ? { height: size.height } : {}),
          }),
        },
      )
      const lint = this.checkTokens(safeId, discovery.workspaceRoot)
      const hints = suggestTokenHints(html, this.readActiveTokens(discovery))
      const diagnostics = await this.buildDiagnostics(discovery, hints, lint.issues.length)
      return {
        ok: true,
        mode: 'live',
        artifact: res.artifact,
        lint,
        diagnostics,
      }
    }

    const engine = this.getEngine(discovery.workspaceRoot)
    engine.ensureLoaded()
    const htmlPath = path.join(engine.artifactsDir, `${safeId}.html`)
    if (intent && intent.trim()) {
      this.aiUndo.captureBeforePaths(intent, [htmlPath], (resolved) =>
        resolved === path.resolve(htmlPath) ? engine.getArtifactEntry(safeId)?.html : undefined,
      )
    }
    const updated = engine.upsertArtifactHtmlImmediate(safeId, html)
    if (!updated) {
      throw new Error(`Failed to write artifact "${safeId}".`)
    }
    await updated.flushPromise
    const lint = checkTokens(updated.entry.artifact, updated.entry.html, engine.getTokensCss())
    const hints = suggestTokenHints(html, engine.getTokens())
    const diagnostics = await this.buildDiagnostics(discovery, hints, lint.issues.length)
    return {
      ok: true,
      mode: 'headless',
      artifact: updated.entry.artifact,
      lint,
      diagnostics,
    }
  }

  async deleteArtifact(artifactId: string, intent?: string): Promise<DeleteArtifactResult> {
    const safeId = validateArtifactId(artifactId)
    const discovery = await this.resolveRuntime()
    if (discovery.mode === 'live' && discovery.runtime) {
      const res = await this.fetchJson<{ ok: boolean; deletedId: string; deletedPath?: string }>(
        `http://127.0.0.1:${discovery.runtime.port}/api/artifacts/${encodeURIComponent(safeId)}`,
        {
          method: 'DELETE',
          body: JSON.stringify({ ...(intent ? { intent } : {}) }),
        },
      )
      return {
        ok: true,
        mode: 'live',
        deletedId: res.deletedId ?? safeId,
        ...(res.deletedPath ? { deletedPath: res.deletedPath } : {}),
      }
    }

    const engine = this.getEngine(discovery.workspaceRoot)
    engine.ensureLoaded()
    const entry = engine.getArtifactEntry(safeId)
    if (!entry) {
      throw new Error(`Artifact "${safeId}" not found.`)
    }
    const htmlPath = path.resolve(entry.artifact.htmlPath)
    const layoutStore = this.getLayoutStore(engine.workspaceRoot)
    const layoutPath = path.resolve(layoutStore.getFilePath())
    const beforeHtml = existsSync(htmlPath) ? readFileSync(htmlPath, 'utf8') : entry.html
    const snapshotMap = new Map<string, string | null>([
      [htmlPath, beforeHtml],
      [layoutPath, existsSync(layoutPath) ? readFileSync(layoutPath, 'utf8') : null],
    ])
    this.aiUndo.push(intent?.trim() || `Delete ${safeId}`, snapshotMap)

    engine.deleteFileImmediate(htmlPath)
    engine.reloadFromDiskFile(htmlPath, null)
    layoutStore.removeArtifact(safeId, true)
    return {
      ok: true,
      mode: 'headless',
      deletedId: safeId,
      deletedPath: htmlPath,
    }
  }

  async arrangeArtifacts(input: ArrangeArtifactsInput & { intent?: string }): Promise<ArrangeArtifactsResult> {
    const discovery = await this.resolveRuntime()
    if (discovery.mode === 'live' && discovery.runtime) {
      const res = await this.fetchJson<{
        ok: boolean
        mode?: ArrangeArtifactsInput['mode']
        movedCount?: number
        frames?: Array<{ id: string; x: number; y: number }>
      }>(`http://127.0.0.1:${discovery.runtime.port}/api/layout/arrange`, {
        method: 'POST',
        body: JSON.stringify(input),
      })
      return {
        ok: true,
        mode: 'live',
        layoutMode: res.mode ?? input.mode,
        movedCount: res.movedCount ?? res.frames?.length ?? 0,
        frames: res.frames ?? [],
      }
    }

    const engine = this.getEngine(discovery.workspaceRoot)
    engine.ensureLoaded()
    const layoutStore = this.getLayoutStore(engine.workspaceRoot)
    const artifacts = engine.listArtifacts()
    const resolved = layoutStore.reconcileArtifacts(
      artifacts.map((art) => ({
        id: art.id,
        width: DEFAULT_ARTBOARD_WIDTH,
        height: DEFAULT_ARTBOARD_HEIGHT,
      })),
      false,
    )
    const planned = computeArrangedPositions(resolved, input)
    if (planned.length > 0) {
      const layoutPath = path.resolve(layoutStore.getFilePath())
      const beforeLayout = existsSync(layoutPath) ? readFileSync(layoutPath, 'utf8') : null
      this.aiUndo.push(
        input.intent?.trim() || `Arrange ${planned.length} artboard(s) (${input.mode})`,
        new Map([[layoutPath, beforeLayout]]),
      )
      const byId = new Map(resolved.map((f) => [f.id, f]))
      for (const item of planned) {
        const prev = byId.get(item.id)
        layoutStore.setPosition(
          item.id,
          {
            x: item.x,
            y: item.y,
            ...(prev ? { width: prev.width, height: prev.height } : {}),
          },
          false,
        )
      }
      await layoutStore.flushNow()
    }
    return {
      ok: true,
      mode: 'headless',
      layoutMode: input.mode,
      movedCount: planned.length,
      frames: planned,
    }
  }

  async promoteToArtifact(params: PromoteToArtifactParams): Promise<PromoteToArtifactResult> {
    const sourceId = params.sourceId !== undefined ? validateArtifactId(params.sourceId) : undefined
    let baseName: string
    if (params.name !== undefined) {
      baseName = validateFamilyName(params.name)
    } else if (sourceId) {
      const parsedSource = artifactBaseName(`${sourceId}.html`)
      if (!parsedSource) {
        throw new Error(`Cannot derive artifact family name from sourceId "${sourceId}".`)
      }
      baseName = validateFamilyName(parsedSource.baseName)
    } else {
      throw new Error('promote_to_artifact requires either "name" or "sourceId".')
    }

    const rawProjections = params.projections && params.projections.length > 0 ? params.projections : ['web', 'slides']
    const projections: Array<'web' | 'slides' | 'spec'> = []
    for (const proj of rawProjections) {
      if (proj !== 'web' && proj !== 'slides' && proj !== 'spec') {
        throw new Error(`Unsupported projection "${String(proj)}". Expected "web", "slides", or "spec".`)
      }
      if (!projections.includes(proj)) projections.push(proj)
    }

    if (params.data !== undefined) {
      validateDataMap(params.data)
    }

    const discovery = await this.resolveRuntime()
    const workspaceRoot = discovery.workspaceRoot
    const artifactsDir = path.join(workspaceRoot, 'design-system', 'artifacts')
    mkdirSync(artifactsDir, { recursive: true })

    let sourceHtml: string | undefined
    if (sourceId) {
      const read = await this.readArtifact(sourceId)
      validateHtmlGuardrails(read.html)
      sourceHtml = read.html
    }

    const htmlByProjection: Partial<Record<'web' | 'slides' | 'spec', string>> = {}
    for (const proj of projections) {
      const provided = params.htmlByProjection?.[proj]
      const html = provided ?? sourceHtml ?? buildStarterProjectionHtml(baseName, proj, params.data)
      validateHtmlGuardrails(html)
      htmlByProjection[proj] = html
    }

    if (discovery.mode === 'live' && discovery.runtime) {
      const res = await this.fetchJson<{
        name: string
        dataPath?: string
        artifacts: DesignArtifact[]
        updatedFiles: string[]
        lintReports: Array<{ artifactId: string } & TokenLintResult>
      }>(`http://127.0.0.1:${discovery.runtime.port}/api/artifacts/promote`, {
        method: 'POST',
        body: JSON.stringify({
          ...(sourceId ? { sourceId } : {}),
          name: baseName,
          projections,
          ...(params.data !== undefined ? { data: params.data } : {}),
          htmlByProjection,
          ...(params.intent ? { intent: params.intent } : {}),
        }),
      })
      const diagnostics = await this.buildDiagnostics(
        discovery,
        [],
        res.lintReports.reduce((acc, r) => acc + r.issues.length, 0),
      )
      return {
        name: res.name,
        mode: 'live',
        ...(res.dataPath ? { dataPath: res.dataPath } : {}),
        artifacts: res.artifacts,
        updatedFiles: res.updatedFiles,
        lintReports: res.lintReports,
        diagnostics,
      }
    }

    const engine = this.getEngine(workspaceRoot)
    engine.ensureLoaded()
    const dataPath = path.join(artifactsDir, `${baseName}.data.yaml`)
    const targetPaths: string[] = projections.map((proj) => path.join(artifactsDir, `${baseName}.${proj}.html`))
    if (params.data !== undefined) {
      targetPaths.unshift(dataPath)
    }
    if (params.intent && params.intent.trim()) {
      this.aiUndo.captureBeforePaths(params.intent, targetPaths)
    }

    const flushes: Promise<void>[] = []
    const updatedFiles: string[] = []
    let resolvedDataPath: string | undefined = existsSync(dataPath) ? dataPath : undefined

    if (params.data !== undefined) {
      const yamlText = yamlStringify(params.data)
      await engine.writeFileImmediate(dataPath, yamlText)
      updatedFiles.push(dataPath)
      resolvedDataPath = dataPath
    }

    const artifacts: DesignArtifact[] = []
    const lintReports: Array<{ artifactId: string } & TokenLintResult> = []

    for (const proj of projections) {
      const artifactId = `${baseName}.${proj}`
      const html = htmlByProjection[proj]!
      const updated = engine.upsertArtifactHtmlImmediate(artifactId, html)
      if (!updated) {
        throw new Error(`Failed to write promoted artifact "${artifactId}".`)
      }
      artifacts.push(updated.entry.artifact)
      updatedFiles.push(updated.entry.artifact.htmlPath)
      lintReports.push({
        artifactId,
        ...checkTokens(updated.entry.artifact, updated.entry.html, engine.getTokensCss()),
      })
      flushes.push(updated.flushPromise)
    }

    await Promise.all(flushes)

    const diagnostics = await this.buildDiagnostics(
      discovery,
      [],
      lintReports.reduce((acc, r) => acc + r.issues.length, 0),
    )

    return {
      name: baseName,
      mode: 'headless',
      ...(resolvedDataPath ? { dataPath: resolvedDataPath } : {}),
      artifacts,
      updatedFiles,
      lintReports,
      diagnostics,
    }
  }

  async queryTokens(params: QueryTokensParams = {}): Promise<QueryTokensResult> {
    const discovery = await this.resolveRuntime()
    let tokens: DesignToken[]
    let themes: string[]

    if (discovery.mode === 'live' && discovery.runtime) {
      tokens = await this.fetchJson<DesignToken[]>(
        `http://127.0.0.1:${discovery.runtime.port}/api/canvases/default/tokens`,
      )
      themes = themesOf(tokens)
    } else {
      const engine = this.getEngine(discovery.workspaceRoot)
      engine.ensureLoaded()
      tokens = engine.getTokens()
      themes = engine.getTokenThemes()
    }

    let filtered = [...tokens]
    if (params.type) {
      filtered = filtered.filter((t) => t.type === params.type)
    }
    if (params.theme) {
      const targetTheme = params.theme.trim().toLowerCase()
      if (targetTheme && targetTheme !== 'default') {
        filtered = filtered.filter((t) => t.themes && Object.prototype.hasOwnProperty.call(t.themes, targetTheme))
      }
    }
    if (params.query && params.query.trim()) {
      const q = params.query.trim()
      if (q.includes('*')) {
        filtered = tokensNamed(filtered, q)
      } else {
        const lower = q.toLowerCase()
        filtered = filtered.filter(
          (t) =>
            t.name.toLowerCase().includes(lower) ||
            t.value.toLowerCase().includes(lower) ||
            (t.description?.toLowerCase().includes(lower) ?? false),
        )
      }
    }

    return {
      mode: discovery.mode,
      total: tokens.length,
      count: filtered.length,
      themes,
      tokens: filtered,
    }
  }

  async updateToken(params: UpdateTokenParams): Promise<UpdateTokenResult> {
    const name = normalizeTokenName(params.name)
    if (!isTokenName(name)) {
      throw new Error(`Invalid token name "${params.name}". Expected CSS custom property such as "--color-brand".`)
    }
    const value = normalizeTokenValue(params.value)
    if (value === null) {
      throw new Error(`Invalid token value "${params.value}".`)
    }
    const rawTheme = params.theme?.trim().toLowerCase()
    const theme = rawTheme && rawTheme !== 'default' ? rawTheme : undefined
    if (theme !== undefined && !isThemeName(theme)) {
      throw new Error(`Invalid theme name "${params.theme}".`)
    }

    const discovery = await this.resolveRuntime()
    if (discovery.mode === 'live' && discovery.runtime) {
      const baseUrl = `http://127.0.0.1:${discovery.runtime.port}`
      const editBody: Record<string, unknown> = theme
        ? {
            themes: { [theme]: value },
            ...(params.type ? { type: params.type } : {}),
            ...(params.description ? { description: params.description } : {}),
            ...(params.intent ? { intent: params.intent } : {}),
          }
        : {
            value,
            ...(params.type ? { type: params.type } : {}),
            ...(params.description ? { description: params.description } : {}),
            ...(params.intent ? { intent: params.intent } : {}),
          }

      const putRes = await fetch(`${baseUrl}/api/canvases/default/tokens/${encodeURIComponent(name)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(editBody),
        signal: AbortSignal.timeout(5000),
      })

      let outTokens: DesignToken[]
      if (putRes.ok) {
        const parsed = (await putRes.json()) as { tokens: DesignToken[] }
        outTokens = parsed.tokens
      } else {
        const errBody = (await putRes.json().catch(() => null)) as { error?: string } | null
        const errMsg = errBody?.error ?? `HTTP ${putRes.status}`
        if (putRes.status === 400 && errMsg.includes('no token named')) {
          const createBody = {
            name,
            type: params.type ?? inferTokenType(name, value),
            value,
            ...(theme ? { themes: { [theme]: value } } : {}),
            ...(params.description ? { description: params.description } : {}),
            ...(params.intent ? { intent: params.intent } : {}),
          }
          const created = await this.fetchJson<{ tokens: DesignToken[] }>(`${baseUrl}/api/canvases/default/tokens`, {
            method: 'POST',
            body: JSON.stringify(createBody),
          })
          outTokens = created.tokens
        } else {
          throw new Error(errMsg)
        }
      }

      const diagnostics = await this.buildDiagnostics(discovery, [])
      return {
        ok: true,
        mode: 'live',
        name,
        value,
        ...(theme ? { theme } : {}),
        tokens: outTokens,
        tokenThemes: themesOf(outTokens),
        diagnostics,
      }
    }

    const engine = this.getEngine(discovery.workspaceRoot)
    engine.ensureLoaded()
    if (params.intent && params.intent.trim()) {
      this.aiUndo.captureBeforePaths(params.intent, [engine.tokensCssPath], () => engine.getTokensCss())
    }
    const updated = engine.updateTokenImmediate(name, value, theme)
    await updated.flushPromise
    const diagnostics = await this.buildDiagnostics(discovery, [])
    return {
      ok: true,
      mode: 'headless',
      name,
      value,
      ...(theme ? { theme } : {}),
      tokens: updated.tokens,
      tokenThemes: updated.tokenThemes,
      diagnostics,
    }
  }

  getDesignRules(): DesignRulesResult {
    const start = performance.now()
    const root = this.cachedDiscovery?.value.workspaceRoot ?? this.workspaceRoot
    const rulesPath = path.join(root, 'design-system', 'DESIGN.md')
    const content = existsSync(rulesPath) ? readFileSync(rulesPath, 'utf8') : ''
    return {
      path: rulesPath,
      content,
      durationMs: performance.now() - start,
    }
  }

  checkTokens(artifactId: string, rootOverride?: string): TokenLintResult {
    const safeId = validateArtifactId(artifactId)
    const info = artifactBaseName(`${safeId}.html`)
    if (!info) {
      throw new Error(`Artifact "${safeId}" has an invalid id.`)
    }
    const root = rootOverride ?? this.cachedDiscovery?.value.workspaceRoot ?? this.workspaceRoot
    const htmlPath = path.join(root, 'design-system', 'artifacts', `${safeId}.html`)
    if (!existsSync(htmlPath)) {
      throw new Error(`Artifact "${safeId}" not found at ${htmlPath}.`)
    }
    const tokensPath = path.join(root, 'design-system', 'tokens.css')
    const html = readFileSync(htmlPath, 'utf8')
    const tokensCss = existsSync(tokensPath) ? readFileSync(tokensPath, 'utf8') : ''
    return checkTokens({ id: safeId, projection: info.projection }, html, tokensCss)
  }

  async patchNode(artifactId: string, op: DomPatchOp, intent?: string): Promise<DomPatchResult> {
    const safeId = validateArtifactId(artifactId)
    const discovery = await this.resolveRuntime()
    const hints =
      op.action === 'update_styles'
        ? suggestTokenHints(op.payload as Record<string, string | number | null>, this.readActiveTokens(discovery))
        : op.action === 'insert_html' && typeof op.payload.html === 'string'
          ? suggestTokenHints(op.payload.html, this.readActiveTokens(discovery))
          : []

    if (discovery.mode === 'live' && discovery.runtime) {
      const res = await this.fetchJson<DomPatchResult>(
        `http://127.0.0.1:${discovery.runtime.port}/api/frames/${encodeURIComponent(safeId)}/patch`,
        {
          method: 'POST',
          body: JSON.stringify({ ...op, ...(intent ? { intent } : {}) }),
        },
      )
      const diagnostics = await this.buildDiagnostics(discovery, hints)
      return { ...res, diagnostics }
    }

    const engine = this.getEngine(discovery.workspaceRoot)
    engine.ensureLoaded()
    const entry = engine.getArtifactEntry(safeId)
    const beforeMap = new Map<string, string | null>()
    if (entry && intent && intent.trim()) {
      const candidates = [
        entry.artifact.htmlPath,
        ...findSiblingHtmlFiles(engine.artifactsDir, entry.artifact.name),
        path.join(engine.artifactsDir, `${entry.artifact.name}.data.yaml`),
      ]
      for (const candidate of candidates) {
        const resolved = path.resolve(candidate)
        if (beforeMap.has(resolved)) continue
        beforeMap.set(resolved, existsSync(resolved) ? readFileSync(resolved, 'utf8') : null)
      }
    }

    const { result, flushPromise } = engine.patchArtifactImmediate(safeId, op)
    if (result.ok && intent && intent.trim()) {
      const touched = new Map<string, string | null>()
      for (const f of result.updatedFiles) {
        const resolved = path.resolve(f)
        touched.set(resolved, beforeMap.has(resolved) ? beforeMap.get(resolved)! : null)
      }
      if (touched.size > 0) this.aiUndo.push(intent, touched)
    }
    await flushPromise
    const diagnostics = await this.buildDiagnostics(discovery, hints)
    return { ...result, diagnostics }
  }

  async batchPatch(
    artifactId: string | undefined,
    operations: readonly BatchPatchOperation[],
    intent: string,
    position?: { x: number; y: number },
  ): Promise<BatchPatchResult> {
    const t0 = performance.now()
    if (!Array.isArray(operations) || operations.length === 0) {
      return {
        ok: false,
        disposition: 'REFUSED',
        appliedCount: 0,
        failedIndex: 0,
        reason: 'batch_patch requires a non-empty operations array.',
        updatedFiles: [],
      }
    }
    const cleanIntent = intent.trim()
    if (!cleanIntent) {
      return {
        ok: false,
        disposition: 'REFUSED',
        appliedCount: 0,
        reason: 'batch_patch requires a non-empty intent.',
        updatedFiles: [],
      }
    }

    const cloneOps = operations.filter((op) => op.op === 'clone_artboard')
    const explicitArtifactId = typeof artifactId === 'string' && artifactId.trim().length > 0
    let safeId = ''
    if (explicitArtifactId) {
      safeId = validateArtifactId(artifactId!)
    } else if (cloneOps.length > 0) {
      const candidate = typeof cloneOps[0]?.source === 'string' ? cloneOps[0].source.trim() : ''
      if (!candidate) {
        return {
          ok: false,
          disposition: 'REFUSED',
          appliedCount: 0,
          failedIndex: 0,
          reason: 'clone_artboard requires valid "source" and "target" artifact ids.',
          updatedFiles: [],
        }
      }
      safeId = validateArtifactId(candidate)
    } else {
      throw new Error('Parameter "artifactId" must be a non-empty string unless operations includes clone_artboard.')
    }

    const discovery = await this.resolveRuntime()
    const activeTokens = this.readActiveTokens(discovery)
    const hints: TokenHint[] = []
    for (const op of operations) {
      if (op.styles) hints.push(...suggestTokenHints(op.styles, activeTokens))
      if (typeof op.html === 'string') hints.push(...suggestTokenHints(op.html, activeTokens))
      if (hints.length >= 5) break
    }
    const cappedHints = hints.slice(0, 5)

    if (discovery.mode === 'live' && discovery.runtime) {
      const res = await this.fetchJson<BatchPatchResult>(
        `http://127.0.0.1:${discovery.runtime.port}/api/frames/${encodeURIComponent(safeId)}/batch-patch`,
        {
          method: 'POST',
          body: JSON.stringify({
            operations,
            intent: cleanIntent,
            ...(position ? { position } : {}),
            explicitArtifactId,
          }),
        },
      )
      const diagnostics = await this.buildDiagnostics(discovery, cappedHints)
      return { ...res, diagnostics: res.diagnostics ?? diagnostics }
    }

    const engine = this.getEngine(discovery.workspaceRoot)
    engine.ensureLoaded()
    const layoutStore = this.getLayoutStore(engine.workspaceRoot)

    if (cloneOps.length === 0 && !position) {
      const entry = engine.getArtifactEntry(safeId)
      const beforeMap = new Map<string, string | null>()
      if (entry) {
        const candidates = [
          entry.artifact.htmlPath,
          ...findSiblingHtmlFiles(engine.artifactsDir, entry.artifact.name),
          path.join(engine.artifactsDir, `${entry.artifact.name}.data.yaml`),
        ]
        for (const candidate of candidates) {
          const resolved = path.resolve(candidate)
          if (beforeMap.has(resolved)) continue
          beforeMap.set(resolved, existsSync(resolved) ? readFileSync(resolved, 'utf8') : null)
        }
      }

      const { result, flushPromise } = engine.batchPatchArtifactImmediate(safeId, operations)
      if (result.ok) {
        const touched = new Map<string, string | null>()
        for (const f of result.updatedFiles) {
          const resolved = path.resolve(f)
          touched.set(resolved, beforeMap.has(resolved) ? beforeMap.get(resolved)! : null)
        }
        if (touched.size > 0) this.aiUndo.push(cleanIntent, touched)
      }
      await flushPromise
      const diagnostics = await this.buildDiagnostics(discovery, cappedHints)
      return {
        ...result,
        durationMs: Number((performance.now() - t0).toFixed(3)),
        diagnostics,
      }
    }

    const beforeMap = new Map<string, string | null>()
    const resolvedLayoutPath = path.resolve(layoutStore.getFilePath())
    beforeMap.set(resolvedLayoutPath, existsSync(resolvedLayoutPath) ? readFileSync(resolvedLayoutPath, 'utf8') : null)

    const existingList = engine.listArtifacts()
    const placedBoxes = layoutStore
      .reconcileArtifacts(
        existingList.map((a) => ({ id: a.id })),
        false,
      )
      .map((p) => ({ id: p.id, x: p.x, width: p.width }))

    const stagedWrites = new Map<string, string>()
    const clonedArtifacts: NonNullable<BatchPatchResult['clonedArtifacts']> = []
    const stagedArtifacts = new Map<string, { artifact: DesignArtifact; html: string }>()
    const domOps: Array<{ op: BatchPatchOperation; originalIndex: number }> = []
    let lastClonedId: string | null = null

    for (let i = 0; i < operations.length; i += 1) {
      const op = operations[i]!
      if (op.op !== 'clone_artboard') {
        domOps.push({ op, originalIndex: i })
        continue
      }
      const sourceId = typeof op.source === 'string' ? op.source.trim() : ''
      const targetId = typeof op.target === 'string' ? op.target.trim() : ''
      const sourceInfo = sourceId ? artifactBaseName(`${sourceId}.html`) : null
      const targetInfo = targetId ? artifactBaseName(`${targetId}.html`) : null
      if (!sourceInfo || sourceInfo.id !== sourceId || !targetInfo || targetInfo.id !== targetId) {
        return {
          ok: false,
          disposition: 'REFUSED',
          appliedCount: 0,
          failedIndex: i,
          reason: `clone_artboard at index ${i} requires valid "source" and "target" artifact ids.`,
          updatedFiles: [],
        }
      }

      const sourceStaged = stagedArtifacts.get(sourceId)
      const sourceEngine = engine.getArtifactEntry(sourceId)
      const sourceHtml = sourceStaged?.html ?? sourceEngine?.html
      if (sourceHtml === undefined) {
        return {
          ok: false,
          disposition: 'REFUSED',
          appliedCount: 0,
          failedIndex: i,
          reason: `Source artifact "${sourceId}" not found for clone_artboard.`,
          updatedFiles: [],
        }
      }

      const targetHtmlPath = path.resolve(path.join(engine.artifactsDir, `${targetId}.html`))
      if (!beforeMap.has(targetHtmlPath)) {
        beforeMap.set(targetHtmlPath, existsSync(targetHtmlPath) ? readFileSync(targetHtmlPath, 'utf8') : null)
      }
      stagedWrites.set(targetHtmlPath, sourceHtml)

      const sourceDataPath = path.join(engine.artifactsDir, `${sourceInfo.baseName}.data.yaml`)
      let targetDataPath: string | undefined
      if (sourceInfo.baseName !== targetInfo.baseName && existsSync(sourceDataPath)) {
        targetDataPath = path.resolve(path.join(engine.artifactsDir, `${targetInfo.baseName}.data.yaml`))
        if (!beforeMap.has(targetDataPath)) {
          beforeMap.set(targetDataPath, existsSync(targetDataPath) ? readFileSync(targetDataPath, 'utf8') : null)
        }
        stagedWrites.set(targetDataPath, readFileSync(sourceDataPath, 'utf8'))
      }

      const explicitPos = op.position ?? (cloneOps.length === 1 ? position : undefined)
      const pos =
        explicitPos && Number.isFinite(explicitPos.x) && Number.isFinite(explicitPos.y)
          ? { x: explicitPos.x, y: explicitPos.y }
          : computeAutoPlacement(placedBoxes)

      placedBoxes.push({ id: targetId, x: pos.x, width: DEFAULT_ARTBOARD_WIDTH })
      const targetArtifact: DesignArtifact = {
        id: targetInfo.id,
        name: targetInfo.baseName,
        projection: targetInfo.projection,
        htmlPath: targetHtmlPath,
        ...(targetDataPath ? { dataPath: targetDataPath } : {}),
        sha256: '',
      }
      stagedArtifacts.set(targetId, { artifact: targetArtifact, html: sourceHtml })
      clonedArtifacts.push({
        source: sourceId,
        target: targetId,
        x: pos.x,
        y: pos.y,
        width: DEFAULT_ARTBOARD_WIDTH,
        height: DEFAULT_ARTBOARD_HEIGHT,
      })
      lastClonedId = targetId
    }

    const domTargetId = lastClonedId && (!explicitArtifactId || safeId === cloneOps[0]?.source) ? lastClonedId : safeId
    let domVerification: BatchPatchResult['verification']
    if (domOps.length > 0) {
      const stagedTarget = stagedArtifacts.get(domTargetId)
      const existingTarget = engine.getArtifactEntry(domTargetId)
      const targetArtifact = stagedTarget?.artifact ?? existingTarget?.artifact
      const targetHtml = stagedTarget?.html ?? existingTarget?.html
      if (!targetArtifact || targetHtml === undefined) {
        return {
          ok: false,
          disposition: 'REFUSED',
          appliedCount: 0,
          failedIndex: domOps[0]!.originalIndex,
          reason: `Artifact "${domTargetId}" not found.`,
          updatedFiles: [],
        }
      }

      const candidatePaths = [
        targetArtifact.htmlPath,
        ...findSiblingHtmlFiles(engine.artifactsDir, targetArtifact.name),
        path.join(engine.artifactsDir, `${targetArtifact.name}.data.yaml`),
      ]
      for (const cp of candidatePaths) {
        const resolved = path.resolve(cp)
        if (!beforeMap.has(resolved)) {
          beforeMap.set(resolved, existsSync(resolved) ? readFileSync(resolved, 'utf8') : null)
        }
      }

      const domResult = applyBatchDomPatch({
        artifact: targetArtifact,
        html: targetHtml,
        operations: domOps.map((d) => d.op),
        artifactsDir: engine.artifactsDir,
        writeFile: (absPath, content) => {
          stagedWrites.set(path.resolve(absPath), content)
        },
      })
      if (!domResult.ok) {
        const mappedFailedIndex =
          domResult.failedIndex !== undefined
            ? (domOps[domResult.failedIndex]?.originalIndex ?? domResult.failedIndex)
            : undefined
        return {
          ...domResult,
          ...(mappedFailedIndex !== undefined ? { failedIndex: mappedFailedIndex } : {}),
        }
      }
      domVerification = domResult.verification
    }

    const flushes: Promise<void>[] = []
    const updatedFiles: string[] = []
    for (const [absPath, content] of stagedWrites) {
      engine.recordSelfWrite(absPath, content)
      engine.reloadFromDiskFile(absPath, content)
      updatedFiles.push(absPath)
      flushes.push(flushFileToDisk(absPath, content))
    }

    const layoutUpdates: Record<string, { x: number; y: number }> = {}
    for (const cloned of clonedArtifacts) {
      layoutUpdates[cloned.target] = { x: cloned.x, y: cloned.y }
    }
    if (cloneOps.length === 0 && position && Number.isFinite(position.x) && Number.isFinite(position.y)) {
      layoutUpdates[safeId] = { x: position.x, y: position.y }
    }
    if (Object.keys(layoutUpdates).length > 0) {
      layoutStore.setPositions(layoutUpdates, false)
      updatedFiles.push(resolvedLayoutPath)
      flushes.push(layoutStore.flushNow())
    }

    const touched = new Map<string, string | null>()
    for (const resolved of updatedFiles) {
      touched.set(resolved, beforeMap.has(resolved) ? beforeMap.get(resolved)! : null)
    }
    if (touched.size > 0) {
      this.aiUndo.push(cleanIntent, touched)
    }

    await Promise.all(flushes)
    const diagnostics = await this.buildDiagnostics(discovery, cappedHints)
    return {
      ok: true,
      disposition: 'CARRIED',
      appliedCount: operations.length,
      updatedFiles,
      ...(clonedArtifacts.length > 0 ? { clonedArtifacts } : {}),
      ...(domVerification && domVerification.length > 0 ? { verification: domVerification } : {}),
      durationMs: Number((performance.now() - t0).toFixed(3)),
      diagnostics,
    }
  }

  async undoLastAiEdit(): Promise<{
    ok: boolean
    revertedIntent?: string
    revertedFiles: string[]
    aiUndo: AiUndoState
    error?: string
  }> {
    const discovery = await this.resolveRuntime()
    if (discovery.mode === 'live' && discovery.runtime) {
      return this.fetchJson(`http://127.0.0.1:${discovery.runtime.port}/api/undo-ai`, { method: 'POST' })
    }
    const snapshot = this.aiUndo.pop()
    if (!snapshot) {
      return {
        ok: false,
        revertedFiles: [],
        aiUndo: this.aiUndo.getState(),
        error: 'No AI edits to revert.',
      }
    }
    const engine = this.getEngine(discovery.workspaceRoot)
    const layoutStore = this.getLayoutStore(engine.workspaceRoot)
    const layoutFilePath = path.resolve(layoutStore.getFilePath())
    const flushes: Promise<void>[] = []
    const revertedFiles: string[] = []
    for (const [absPath, beforeContent] of snapshot.files) {
      revertedFiles.push(absPath)
      if (path.resolve(absPath) === layoutFilePath) {
        layoutStore.applyRawSnapshot(beforeContent)
        if (beforeContent === null) {
          rmSync(absPath, { force: true })
        } else {
          flushes.push(flushFileToDisk(absPath, beforeContent))
        }
        continue
      }
      engine.reloadFromDiskFile(absPath, beforeContent)
      if (beforeContent === null) {
        engine.deleteFileImmediate(absPath)
      } else {
        flushes.push(engine.writeFileImmediate(absPath, beforeContent))
      }
    }
    await Promise.all(flushes)
    return {
      ok: true,
      revertedIntent: snapshot.intent,
      revertedFiles,
      aiUndo: this.aiUndo.getState(),
    }
  }

  async getSelection(): Promise<SelectionResult> {
    const discovery = await this.resolveRuntime()
    if (discovery.mode === 'live' && discovery.runtime) {
      const state = await this.fetchJson<LiveSelectionState>(`http://127.0.0.1:${discovery.runtime.port}/api/selection`)
      return {
        mode: 'live',
        connected: true,
        ...state,
      }
    }
    return {
      mode: 'headless',
      connected: false,
      frameId: null,
      frameIds: [],
      nodes: [],
      updatedAt: 0,
    }
  }

  private cleanupBrowserUserDataDir(): void {
    if (!this.browserUserDataDir) return
    const dir = this.browserUserDataDir
    this.browserUserDataDir = null
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch {
      /* ignore temp profile cleanup errors */
    }
  }

  private async getBrowser(): Promise<Browser> {
    if (!this.browserPromise) {
      const executablePath = findChromiumExecutable()
      if (!executablePath) {
        throw new Error(
          'No Chromium binary found. Set CHROME_PATH or PUPPETEER_EXECUTABLE_PATH, or install Chrome/Chromium.',
        )
      }
      // Keep userDataDir path short so Chromium's SingletonSocket never exceeds the 108-byte Unix socket path limit.
      const sysTmp = tmpdir()
      const baseTmp = sysTmp.length <= 50 ? sysTmp : existsSync('/tmp') ? '/tmp' : sysTmp
      const userDataDir = mkdtempSync(path.join(baseTmp, 'rosco-mcp-'))
      this.browserUserDataDir = userDataDir
      this.browserPromise = puppeteer
        .launch({
          executablePath,
          headless: true,
          userDataDir,
          env: {
            ...process.env,
            TMPDIR: baseTmp,
          },
          args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
        })
        .then((browser) => {
          browser.once('disconnected', () => {
            this.browserPromise = null
            this.cleanupBrowserUserDataDir()
          })
          return browser
        })
        .catch((err: unknown) => {
          this.browserPromise = null
          this.cleanupBrowserUserDataDir()
          throw err
        })
    }
    return this.browserPromise
  }

  private async withRenderedPage<T>(
    artifactId: string,
    width: number,
    height: number,
    fn: (page: Page) => Promise<T>,
  ): Promise<T> {
    const safeId = validateArtifactId(artifactId)
    const discovery = await this.resolveRuntime()
    const browser = await this.getBrowser()
    const page = await browser.newPage()
    try {
      await page.setViewport({ width, height, deviceScaleFactor: 1 })
      if (discovery.mode === 'live' && discovery.runtime) {
        const previewUrl = `${discovery.runtime.previewBaseUrl.replace(/\/+$/, '')}/${encodeURIComponent(safeId)}`
        const response = await page.goto(previewUrl, { waitUntil: 'domcontentloaded', timeout: 10000 })
        if (response && response.status() === 404) {
          throw new Error(`Artifact "${safeId}" not found on live preview server.`)
        }
      } else {
        const engine = this.getEngine(discovery.workspaceRoot)
        engine.ensureLoaded()
        const entry = engine.getArtifactEntry(safeId)
        if (!entry) {
          throw new Error(`Artifact "${safeId}" not found.`)
        }
        const docHtml = renderPreviewDocument({
          frameId: safeId,
          html: entry.html,
          tokensCss: engine.getTokensCss(),
          components: engine.getComponents(),
          includeRuntime: false,
          includeLiveWs: false,
        })
        await page.setContent(docHtml, { waitUntil: 'domcontentloaded', timeout: 10000 })
      }

      await page.evaluate(async () => {
        if (document.fonts && typeof document.fonts.ready?.then === 'function') {
          await Promise.race([document.fonts.ready, new Promise((resolve) => setTimeout(resolve, 600))])
        }
        await new Promise<void>((resolve) => {
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
        })
      })

      return await fn(page)
    } finally {
      await page.close().catch(() => {})
    }
  }

  private async tryLiveComputedBounds(
    port: number,
    artifactId: string,
    width: number,
    height: number,
  ): Promise<{ result: ComputedBoundsResult | null; timedOut: boolean }> {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/frames/${encodeURIComponent(artifactId)}/computed-bounds`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ width, height, allowHeadlessFallback: false, timeoutMs: 100 }),
        signal: AbortSignal.timeout(500),
      })
      if (!res.ok) return { result: null, timedOut: false }
      const data = (await res.json()) as Partial<ComputedBoundsResult> & { ok?: boolean }
      if (data.source === 'live-iframe' && Array.isArray(data.nodes)) {
        return {
          result: {
            artifactId,
            source: 'live-iframe',
            viewport: data.viewport ?? { width, height },
            horizontalOverflow: Boolean(data.horizontalOverflow),
            nodes: data.nodes,
            issues: Array.isArray(data.issues) ? data.issues : [],
          },
          timedOut: false,
        }
      }
      return { result: null, timedOut: Boolean(data.liveTimedOut) }
    } catch {
      return { result: null, timedOut: false }
    }
  }

  private async computeHeadlessBounds(
    artifactId: string,
    width: number,
    height: number,
    liveTimedOut: boolean,
  ): Promise<ComputedBoundsResult> {
    return this.withRenderedPage(artifactId, width, height, async (page) => {
      const evaluated = await page.evaluate(
        (vpWidth: number, vpHeight: number) => {
          const issues: LayoutIssue[] = []
          const nodes: ComputedBoundsNode[] = []

          const rootScrollWidth = document.documentElement.scrollWidth
          const rootClientWidth = document.documentElement.clientWidth
          const docHorizontalOverflow = rootScrollWidth > Math.max(vpWidth, rootClientWidth) + 1
          if (docHorizontalOverflow) {
            issues.push({
              nodeId: 'document',
              kind: 'horizontal_scroll',
              detail: `Document scrollWidth (${rootScrollWidth}px) exceeds viewport width (${vpWidth}px).`,
            })
          }

          let anyNodeOverflowX = false
          const elements = document.querySelectorAll('[data-rosco-id]')
          for (const el of elements) {
            const nodeId = el.getAttribute('data-rosco-id') ?? ''
            if (!nodeId) continue
            const tag = el.tagName.toLowerCase()
            const field = el.getAttribute('data-field') ?? undefined
            const r = el.getBoundingClientRect()
            const rect = {
              x: Math.round(r.x * 100) / 100,
              y: Math.round(r.y * 100) / 100,
              width: Math.round(r.width * 100) / 100,
              height: Math.round(r.height * 100) / 100,
            }
            const cs = window.getComputedStyle(el)
            const scrollWidth = el.scrollWidth
            const clientWidth = el.clientWidth
            const scrollHeight = el.scrollHeight
            const clientHeight = el.clientHeight
            const nodeOverflowX = clientWidth > 0 && scrollWidth > clientWidth + 1
            if (nodeOverflowX) anyNodeOverflowX = true

            nodes.push({
              nodeId,
              tag,
              ...(field ? { field } : {}),
              rect,
              scrollWidth,
              clientWidth,
              scrollHeight,
              clientHeight,
              horizontalOverflow: nodeOverflowX,
              computedStyles: {
                display: cs.display,
                position: cs.position,
                color: cs.color,
                backgroundColor: cs.backgroundColor,
                fontSize: cs.fontSize,
                fontFamily: cs.fontFamily,
                overflowX: cs.overflowX,
                overflowY: cs.overflowY,
              },
            })

            if ((r.width <= 0 || r.height <= 0) && cs.display !== 'none' && tag !== 'br' && tag !== 'wbr') {
              issues.push({
                nodeId,
                kind: 'zero_size',
                detail: `<${tag}> rendered with ${rect.width}x${rect.height} bounding box.`,
              })
              continue
            }

            if (r.right <= 0 || r.bottom <= 0 || r.left >= vpWidth) {
              issues.push({
                nodeId,
                kind: 'offscreen',
                detail: `<${tag}> is outside viewport bounds (${rect.x}, ${rect.y}, ${rect.width}x${rect.height} vs ${vpWidth}x${vpHeight}).`,
              })
            }

            const clipsX = cs.overflowX === 'hidden' || cs.overflowX === 'clip' || cs.textOverflow === 'ellipsis'
            const clipsY = cs.overflowY === 'hidden' || cs.overflowY === 'clip'
            if (nodeOverflowX && (clipsX || scrollWidth > vpWidth + 1)) {
              issues.push({
                nodeId,
                kind: 'text_overflow',
                detail: `<${tag}> horizontal content (${scrollWidth}px) overflows clientWidth (${clientWidth}px).`,
              })
            } else if (clientHeight > 0 && clipsY && scrollHeight > clientHeight + 1) {
              issues.push({
                nodeId,
                kind: 'text_overflow',
                detail: `<${tag}> vertical content (${scrollHeight}px) overflows clientHeight (${clientHeight}px).`,
              })
            }
          }

          return {
            horizontalOverflow: docHorizontalOverflow || anyNodeOverflowX,
            issues,
            nodes,
          }
        },
        width,
        height,
      )

      return {
        artifactId,
        source: 'headless-fallback',
        ...(liveTimedOut ? { liveTimedOut: true } : {}),
        viewport: { width, height },
        horizontalOverflow: evaluated.horizontalOverflow,
        nodes: evaluated.nodes,
        issues: evaluated.issues,
      }
    })
  }

  async getComputedBounds(
    artifactId: string,
    viewport?: { width?: number; height?: number; skipLiveRpc?: boolean; liveTimedOut?: boolean },
  ): Promise<ComputedBoundsResult> {
    const safeId = validateArtifactId(artifactId)
    const width = Math.max(100, Math.round(viewport?.width ?? 1280))
    const height = Math.max(100, Math.round(viewport?.height ?? 800))
    let liveTimedOut = Boolean(viewport?.liveTimedOut)
    if (!viewport?.skipLiveRpc) {
      const discovery = await this.resolveRuntime()
      if (discovery.mode === 'live' && discovery.runtime) {
        const live = await this.tryLiveComputedBounds(discovery.runtime.port, safeId, width, height)
        if (live.result) return live.result
        liveTimedOut = live.timedOut
      }
    }
    return this.computeHeadlessBounds(safeId, width, height, liveTimedOut)
  }

  async inspectLayout(
    artifactId: string,
    viewport?: { width?: number; height?: number },
  ): Promise<LayoutInspectionReport> {
    const bounds = await this.getComputedBounds(artifactId, viewport)
    return {
      artifactId: bounds.artifactId,
      source: bounds.source,
      ...(bounds.liveTimedOut ? { liveTimedOut: true } : {}),
      viewport: bounds.viewport,
      issues: bounds.issues,
      nodes: bounds.nodes.map(({ nodeId, tag, field, rect }) => ({
        nodeId,
        tag,
        ...(field ? { field } : {}),
        rect,
      })),
    }
  }

  async captureScreenshot(artifactId: string, options: ScreenshotOptions = {}): Promise<ScreenshotResult> {
    const safeId = validateArtifactId(artifactId)
    const width = Math.max(100, Math.round(options.width ?? 1280))
    const height = Math.max(100, Math.round(options.height ?? 800))
    const fullPage = options.fullPage === true
    const delayMs = clampScreenshotDelayMs(options.delayMs)

    return this.withRenderedPage(safeId, width, height, async (page) => {
      if (delayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, delayMs))
      }
      let base64: string
      if (options.selector) {
        const handle = await page.$(options.selector)
        if (!handle) {
          throw new Error(`Selector "${options.selector}" not found in artifact "${safeId}".`)
        }
        base64 = await handle.screenshot({ type: 'png', encoding: 'base64' })
      } else {
        base64 = await page.screenshot({ type: 'png', fullPage, encoding: 'base64' })
      }

      const byteLength = Buffer.from(base64, 'base64').byteLength
      return {
        artifactId: safeId,
        mimeType: 'image/png',
        width,
        height,
        byteLength,
        delayMs,
        base64,
      }
    })
  }

  async getPluginContract(): Promise<{
    mode: 'live' | 'headless'
    version: string
    contract: string
  }> {
    const discovery = await this.resolveRuntime()
    if (discovery.mode === 'live' && discovery.runtime) {
      const res = await this.fetchJson<{ version: string; contract: string }>(
        `http://127.0.0.1:${discovery.runtime.port}/api/plugins/contract`,
      )
      return { mode: 'live', version: res.version, contract: res.contract }
    }
    const host = this.getPluginHost(discovery.workspaceRoot)
    return {
      mode: 'headless',
      version: '1.0',
      contract: host.getContractText(discovery.workspaceRoot),
    }
  }

  async listPlugins(): Promise<{
    mode: 'live' | 'headless'
    config: PluginConfig
    plugins: PluginSummary[]
  }> {
    const discovery = await this.resolveRuntime()
    if (discovery.mode === 'live' && discovery.runtime) {
      const res = await this.fetchJson<{ config: PluginConfig; plugins: PluginSummary[] }>(
        `http://127.0.0.1:${discovery.runtime.port}/api/plugins`,
      )
      return { mode: 'live', config: res.config, plugins: res.plugins }
    }
    const host = this.getPluginHost(discovery.workspaceRoot)
    const plugins = await host.reload(discovery.workspaceRoot)
    return {
      mode: 'headless',
      config: host.getConfig(),
      plugins,
    }
  }

  async readPlugin(id: string): Promise<{
    mode: 'live' | 'headless'
    id: string
    name: string
    sourcePath: string
    source: string
    ok: boolean
    error?: string
  }> {
    const cleanId = id.trim().replace(/\.ts$/i, '')
    if (!/^[a-z0-9][a-z0-9._-]*$/i.test(cleanId)) {
      throw new Error(`Invalid plugin id "${id}".`)
    }
    const discovery = await this.resolveRuntime()
    if (discovery.mode === 'live' && discovery.runtime) {
      const res = await this.fetchJson<{
        id: string
        name: string
        sourcePath: string
        source: string
        ok: boolean
        error?: string
      }>(`http://127.0.0.1:${discovery.runtime.port}/api/plugins/${encodeURIComponent(cleanId)}/source`)
      return { mode: 'live', ...res }
    }
    const host = this.getPluginHost(discovery.workspaceRoot)
    await host.reload(discovery.workspaceRoot)
    const record = host.get(cleanId)
    if (!record) {
      throw new Error(`Plugin "${cleanId}" not found.`)
    }
    return {
      mode: 'headless',
      id: record.summary.id,
      name: record.summary.name,
      sourcePath: record.summary.sourcePath,
      source: record.source,
      ok: record.summary.ok,
      ...(record.summary.error ? { error: record.summary.error } : {}),
    }
  }

  async writePlugin(params: { id: string; code: string; enable?: boolean }): Promise<{
    ok: boolean
    mode: 'live' | 'headless'
    plugin?: PluginSummary
    config: PluginConfig
    plugins: PluginSummary[]
    error?: string
    diagnostics?: PluginCompileDiagnostic[]
  }> {
    const cleanId = params.id.trim().replace(/\.ts$/i, '')
    if (!/^[a-z0-9][a-z0-9._-]*$/i.test(cleanId)) {
      throw new Error(`Invalid plugin id "${params.id}".`)
    }
    const discovery = await this.resolveRuntime()
    const compiled = await compilePluginCodeInMemory(cleanId, params.code, discovery.workspaceRoot)
    if (!compiled.ok) {
      return {
        ok: false,
        mode: discovery.mode,
        config: this.getPluginHost(discovery.workspaceRoot).getConfig(),
        plugins: this.getPluginHost(discovery.workspaceRoot).list(),
        error: compiled.error ?? `Failed to compile plugin "${cleanId}".`,
        diagnostics: compiled.diagnostics,
      }
    }

    if (discovery.mode === 'live' && discovery.runtime) {
      const res = await fetch(`http://127.0.0.1:${discovery.runtime.port}/api/plugins/${encodeURIComponent(cleanId)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code: params.code,
          ...(params.enable !== undefined ? { enable: params.enable } : {}),
        }),
        signal: AbortSignal.timeout(5000),
      })
      const body = (await res.json()) as {
        ok: boolean
        plugin?: PluginSummary
        config?: PluginConfig
        plugins?: PluginSummary[]
        error?: string
        diagnostics?: PluginCompileDiagnostic[]
      }
      return {
        ok: body.ok,
        mode: 'live',
        ...(body.plugin ? { plugin: body.plugin } : {}),
        config: body.config ?? { enabled: [], disabled: [] },
        plugins: body.plugins ?? [],
        ...(body.error ? { error: body.error } : {}),
        ...(body.diagnostics ? { diagnostics: body.diagnostics } : {}),
      }
    }

    const host = this.getPluginHost(discovery.workspaceRoot)
    const out = await host.writePlugin(cleanId, params.code, params.enable)
    return {
      ok: out.ok,
      mode: 'headless',
      ...(out.plugin ? { plugin: out.plugin } : {}),
      config: out.config,
      plugins: out.plugins,
      ...(out.error ? { error: out.error } : {}),
      ...(out.diagnostics ? { diagnostics: out.diagnostics } : {}),
    }
  }

  async togglePlugin(
    id: string,
    enabled: boolean,
  ): Promise<{
    mode: 'live' | 'headless'
    config: PluginConfig
    plugins: PluginSummary[]
  }> {
    const cleanId = id.trim().replace(/\.ts$/i, '')
    const discovery = await this.resolveRuntime()
    if (discovery.mode === 'live' && discovery.runtime) {
      const res = await this.fetchJson<{ config: PluginConfig; plugins: PluginSummary[] }>(
        `http://127.0.0.1:${discovery.runtime.port}/api/plugins/toggle`,
        {
          method: 'POST',
          body: JSON.stringify({ id: cleanId, enabled }),
        },
      )
      return { mode: 'live', config: res.config, plugins: res.plugins }
    }
    const host = this.getPluginHost(discovery.workspaceRoot)
    await host.reload(discovery.workspaceRoot)
    const res = await host.togglePlugin(cleanId, enabled)
    return {
      mode: 'headless',
      config: res.config,
      plugins: res.plugins,
    }
  }

  async getUiTheme(): Promise<{
    mode: 'live' | 'headless'
    exists: boolean
    css: string
    path: string
    updatedAt: number | null
  }> {
    const discovery = await this.resolveRuntime()
    if (discovery.mode === 'live' && discovery.runtime) {
      const res = await this.fetchJson<{ exists: boolean; css: string; path: string; updatedAt: number | null }>(
        `http://127.0.0.1:${discovery.runtime.port}/api/ui-theme`,
      )
      return { mode: 'live', ...res }
    }
    const state = readUiTheme(discovery.workspaceRoot)
    return {
      mode: 'headless',
      exists: state.exists,
      css: state.css,
      path: state.path,
      updatedAt: state.updatedAt,
    }
  }

  async updateUiTheme(params: { css?: string; reset?: boolean }): Promise<{
    ok: true
    mode: 'live' | 'headless'
    exists: boolean
    css: string
    path: string
    updatedAt: number | null
  }> {
    const shouldReset = params.reset === true || (typeof params.css === 'string' && params.css.trim() === '')
    if (!shouldReset && typeof params.css !== 'string') {
      throw new Error('Provide either "css" (string) or "reset: true".')
    }
    const discovery = await this.resolveRuntime()
    if (discovery.mode === 'live' && discovery.runtime) {
      const url = `http://127.0.0.1:${discovery.runtime.port}/api/ui-theme`
      const res = shouldReset
        ? await this.fetchJson<{ ok: true; exists: boolean; css: string; path: string; updatedAt: number | null }>(
            url,
            { method: 'DELETE' },
          )
        : await this.fetchJson<{ ok: true; exists: boolean; css: string; path: string; updatedAt: number | null }>(
            url,
            { method: 'POST', body: JSON.stringify({ css: params.css }) },
          )
      return { ...res, mode: 'live' }
    }
    const state = shouldReset
      ? deleteUiTheme(discovery.workspaceRoot)
      : await writeUiTheme(discovery.workspaceRoot, params.css!)
    return {
      ok: true,
      mode: 'headless',
      exists: state.exists,
      css: state.css,
      path: state.path,
      updatedAt: state.updatedAt,
    }
  }

  async close(): Promise<void> {
    if (this.engine) {
      this.engine.close()
      this.engine = null
    }
    if (this.layoutStore) {
      this.layoutStore.close()
      this.layoutStore = null
    }
    this.pluginHost = null
    if (this.browserPromise) {
      const pending = this.browserPromise
      this.browserPromise = null
      try {
        const browser = await pending
        await browser.close()
      } catch {
        /* ignore close errors */
      }
    }
    this.cleanupBrowserUserDataDir()
  }
}
