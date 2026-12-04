import { execFile } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync, watch, type FSWatcher } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { build as esbuild } from 'esbuild'
import { fastContentHash, flushFileToDisk } from '../packages/design-engine/src/fastIo.ts'
import type {
  PluginCategory,
  PluginCompileDiagnostic,
  PluginConfig,
  PluginSummary,
  PluginZone,
} from '../shared/types.ts'
import { env } from './env.ts'

const execFileAsync = promisify(execFile)

interface BunBuildOutputLike {
  text: () => Promise<string>
}

interface BunBuildLogLike {
  message?: string
  position?: {
    line?: number
    column?: number
    file?: string
  } | null
}

interface BunBuildResultLike {
  success: boolean
  outputs: BunBuildOutputLike[]
  logs?: BunBuildLogLike[]
}

interface BunBuildRuntimeLike {
  build?: (config: {
    entrypoints: string[]
    files?: Record<string, string>
    target: 'browser'
    format: 'esm'
    minify?: boolean
    throw?: boolean
  }) => Promise<BunBuildResultLike>
}

export interface LoadedPluginRecord {
  summary: PluginSummary
  bundleJs: string | null
  source: string
}

export interface CompileInMemoryResult {
  ok: boolean
  code?: string
  error?: string
  diagnostics: PluginCompileDiagnostic[]
}

export interface WorkspaceFileEntry {
  path: string
  category: 'artboard' | 'token' | 'asset' | 'plugin' | 'doc'
  size: number
  lastModified: number
  gitStatus?: 'M' | 'U' | 'A' | 'D'
}

export const DEFAULT_ENABLED_PLUGINS: readonly string[] = ['responsive-viewport', 'a11y-layout-lens', 'import-studio']

export const DEFAULT_DISABLED_PLUGINS: readonly string[] = ['webhooks', 'git-sync', 'studio-buddy']

export const FIXED_PLUGIN_ZONES: Readonly<Record<string, PluginZone>> = {
  'responsive-viewport': 'top-bar',
  'a11y-layout-lens': 'top-bar',
  'import-studio': 'top-bar',
  'git-sync': 'top-bar',
  webhooks: 'floating',
  'studio-buddy': 'floating',
}

const DEVELOPER_PLUGINS = new Set<string>(['webhooks', 'git-sync', 'studio-buddy'])
const OPT_IN_PLUGINS = new Set<string>(['webhooks', 'git-sync', 'studio-buddy'])
const SAFE_PLUGIN_ID_RE = /^[a-z0-9][a-z0-9._-]*$/i
const CONTRACT_FALLBACK_PATH = fileURLToPath(
  new URL('../packages/plugin-contract/plugin-contract.d.ts', import.meta.url),
)
const MAX_COMPILE_CACHE_ENTRIES = 256
const GIT_STATUS_TTL_MS = 500
const IGNORED_SCAN_DIRS = new Set(['node_modules', '.git', 'dist'])

interface GitStatusCacheEntry {
  statusByRel: Map<string, 'M' | 'U' | 'A' | 'D'>
  expiresAt: number
  indexPath: string | null
  indexMtimeMs: number | null
}

const compileCache = new Map<string, CompileInMemoryResult>()
let compileCacheHits = 0
let compileCacheMisses = 0

function cacheCompileResult(cacheKey: string, result: CompileInMemoryResult): void {
  if (!result.ok || result.code === undefined) return
  compileCache.set(cacheKey, result)
  if (compileCache.size > MAX_COMPILE_CACHE_ENTRIES) {
    const oldestKey = compileCache.keys().next().value
    if (oldestKey !== undefined) {
      compileCache.delete(oldestKey)
    }
  }
}

export function resolveGitIndexPath(workspaceRoot: string): string | null {
  let cur = path.resolve(workspaceRoot)
  while (true) {
    const dotGit = path.join(cur, '.git')
    if (existsSync(dotGit)) {
      try {
        const st = statSync(dotGit)
        if (st.isDirectory()) {
          return path.join(dotGit, 'index')
        }
        if (st.isFile()) {
          const raw = readFileSync(dotGit, 'utf8')
          const match = /^gitdir:\s*(.+)$/m.exec(raw)
          if (match?.[1]) {
            const gitDir = path.resolve(cur, match[1].trim())
            if (existsSync(gitDir)) {
              return path.join(gitDir, 'index')
            }
          }
        }
      } catch {
        return null
      }
    }
    const parent = path.dirname(cur)
    if (parent === cur) break
    cur = parent
  }
  return null
}

function readIndexMtimeMs(indexPath: string | null): number | null {
  if (!indexPath || !existsSync(indexPath)) return null
  try {
    return statSync(indexPath).mtimeMs
  } catch {
    return null
  }
}

function getBunBuild(): BunBuildRuntimeLike['build'] | undefined {
  const bun = (globalThis as { Bun?: BunBuildRuntimeLike }).Bun
  return typeof bun?.build === 'function' ? bun.build.bind(bun) : undefined
}

function pluginDefinitionSlice(source: string): string {
  const namedExport = /export\s+default\s+([A-Za-z_$][\w$]*)\b/.exec(source)
  if (namedExport?.[1]) {
    const escaped = namedExport[1].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const declRe = new RegExp(`(?:const|let|var)\\s+${escaped}(?:\\s*:[^=]+)?\\s*=\\s*\\{`)
    const declMatch = declRe.exec(source)
    if (declMatch) {
      return source.slice(declMatch.index)
    }
  }
  const inlineExport = /export\s+default\s*\{/.exec(source)
  if (inlineExport) {
    return source.slice(inlineExport.index)
  }
  return source
}

function extractStringField(source: string, key: string): string | undefined {
  const re = new RegExp(`\\b${key}\\s*:\\s*['"\`]([^'"\`]+)['"\`]`)
  const match = re.exec(source)
  return match?.[1]?.trim()
}

function extractCategory(source: string, id: string): PluginCategory {
  const explicit = extractStringField(source, 'category')
  if (explicit === 'developer' || explicit === 'studio') return explicit
  return DEVELOPER_PLUGINS.has(id) ? 'developer' : 'studio'
}

function resolvePluginZone(id: string, source: string): PluginZone {
  const locked = FIXED_PLUGIN_ZONES[id]
  if (locked) return locked
  const explicit = extractStringField(source, 'zone')
  if (explicit === 'left' || explicit === 'right' || explicit === 'top-bar' || explicit === 'floating') {
    return explicit
  }
  return 'right'
}

export function validatePluginId(rawId: string): string {
  const clean = rawId.trim().replace(/\.ts$/i, '')
  if (!clean || !SAFE_PLUGIN_ID_RE.test(clean) || clean.includes('..') || clean.includes('/') || clean.includes('\\')) {
    throw new Error(`Invalid plugin id "${rawId}". Use alphanumeric characters, hyphens, underscores, or dots.`)
  }
  return clean
}

export function defaultPluginsConfig(): PluginConfig {
  return {
    enabled: [...DEFAULT_ENABLED_PLUGINS],
    disabled: [...DEFAULT_DISABLED_PLUGINS],
  }
}

export function readPluginsConfig(workspaceRoot: string): PluginConfig {
  const configPath = path.join(path.resolve(workspaceRoot), '.canvas', 'plugins.config.json')
  if (!existsSync(configPath)) {
    return defaultPluginsConfig()
  }
  try {
    const raw = JSON.parse(readFileSync(configPath, 'utf8')) as unknown
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      return defaultPluginsConfig()
    }
    const rec = raw as Record<string, unknown>
    const enabled = Array.isArray(rec.enabled)
      ? rec.enabled.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
      : [...DEFAULT_ENABLED_PLUGINS]
    const disabled = Array.isArray(rec.disabled)
      ? rec.disabled.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
      : [...DEFAULT_DISABLED_PLUGINS]
    return {
      enabled: [...new Set(enabled)],
      disabled: [...new Set(disabled)],
    }
  } catch {
    return defaultPluginsConfig()
  }
}

export async function writePluginsConfig(workspaceRoot: string, config: PluginConfig): Promise<PluginConfig> {
  const normalized: PluginConfig = {
    enabled: [...new Set(config.enabled.filter((id) => !config.disabled.includes(id)))],
    disabled: [...new Set(config.disabled)],
  }
  const configPath = path.join(path.resolve(workspaceRoot), '.canvas', 'plugins.config.json')
  await flushFileToDisk(configPath, JSON.stringify(normalized, null, 2) + '\n')
  return normalized
}

export function isPluginEnabledInConfig(id: string, config: PluginConfig): boolean {
  if (config.disabled.includes(id)) return false
  if (config.enabled.includes(id)) return true
  return !OPT_IN_PLUGINS.has(id)
}

function formatDiagnosticsMessage(diagnostics: readonly PluginCompileDiagnostic[], fallback: string): string {
  if (diagnostics.length === 0) return fallback
  return diagnostics
    .map((d) => {
      const loc =
        typeof d.line === 'number' ? (typeof d.column === 'number' ? `(${d.line}:${d.column}) ` : `(${d.line}) `) : ''
      return `${loc}${d.message}`
    })
    .join('; ')
}

/**
 * Compile TypeScript plugin source strictly in RAM using runtime `Bun.build` (with `esbuild` fallback on Node).
 * Never touches disk.
 */
export async function compilePluginCodeInMemory(
  id: string,
  code: string,
  workspaceRoot?: string,
): Promise<CompileInMemoryResult> {
  const cacheKey = fastContentHash(code)
  const cached = compileCache.get(cacheKey)
  if (cached && cached.ok) {
    compileCacheHits += 1
    return cached
  }
  compileCacheMisses += 1

  const virtualEntry = `/virtual-plugin-${id}.ts`
  const bunBuild = getBunBuild()
  if (bunBuild) {
    try {
      const result = await bunBuild({
        entrypoints: [virtualEntry],
        files: { [virtualEntry]: code },
        target: 'browser',
        format: 'esm',
        minify: false,
        throw: false,
      })
      if (!result.success || result.outputs.length === 0) {
        const diagnostics: PluginCompileDiagnostic[] = (result.logs ?? []).map((log) => ({
          ...(typeof log.position?.line === 'number' ? { line: log.position.line } : {}),
          ...(typeof log.position?.column === 'number' ? { column: log.position.column } : {}),
          message: log.message ?? 'Plugin compilation failed.',
        }))
        const errMsg = formatDiagnosticsMessage(diagnostics, `Bun.build failed to compile plugin "${id}".`)
        return { ok: false, error: errMsg, diagnostics }
      }
      const outText = await result.outputs[0]!.text()
      const okResult: CompileInMemoryResult = { ok: true, code: outText, diagnostics: [] }
      cacheCompileResult(cacheKey, okResult)
      return okResult
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      return { ok: false, error: msg, diagnostics: [{ message: msg }] }
    }
  }

  try {
    const built = await esbuild({
      stdin: {
        contents: code,
        loader: 'ts',
        sourcefile: `${id}.ts`,
        ...(workspaceRoot ? { resolveDir: path.join(path.resolve(workspaceRoot), '.canvas', 'plugins') } : {}),
      },
      bundle: true,
      format: 'esm',
      platform: 'browser',
      target: 'es2022',
      write: false,
      logLevel: 'silent',
    })
    const output = built.outputFiles[0]?.text
    if (output === undefined) {
      return {
        ok: false,
        error: `esbuild produced no output for plugin "${id}".`,
        diagnostics: [{ message: `esbuild produced no output for plugin "${id}".` }],
      }
    }
    const okResult: CompileInMemoryResult = { ok: true, code: output, diagnostics: [] }
    cacheCompileResult(cacheKey, okResult)
    return okResult
  } catch (err) {
    const rawErrors =
      typeof err === 'object' && err !== null && 'errors' in err && Array.isArray((err as { errors?: unknown }).errors)
        ? (err as { errors: Array<{ text?: string; location?: { line?: number; column?: number } | null }> }).errors
        : []
    const diagnostics: PluginCompileDiagnostic[] =
      rawErrors.length > 0
        ? rawErrors.map((e) => ({
            ...(typeof e.location?.line === 'number' ? { line: e.location.line } : {}),
            ...(typeof e.location?.column === 'number' ? { column: e.location.column } : {}),
            message: e.text ?? 'Compile error',
          }))
        : [{ message: err instanceof Error ? err.message : String(err) }]
    const errMsg = formatDiagnosticsMessage(diagnostics, err instanceof Error ? err.message : String(err))
    return { ok: false, error: errMsg, diagnostics }
  }
}

async function compilePluginFileInMemory(
  filePath: string,
  source: string,
  workspaceRoot: string,
): Promise<CompileInMemoryResult> {
  const baseId = path.basename(filePath).replace(/\.(ts|js|mts|mjs)$/i, '')
  return compilePluginCodeInMemory(baseId, source, workspaceRoot)
}

export async function bundleWorkspaceEntryInMemory(
  workspaceRoot: string,
  entryPath: string,
): Promise<CompileInMemoryResult> {
  const root = path.resolve(workspaceRoot)
  const cleanRel = entryPath.trim()
  if (!cleanRel) {
    return {
      ok: false,
      error: 'entryPath must not be empty.',
      diagnostics: [{ message: 'entryPath must not be empty.' }],
    }
  }
  const resolved = path.resolve(root, cleanRel)
  if (resolved !== root && !resolved.startsWith(root + path.sep)) {
    return {
      ok: false,
      error: 'entryPath escapes the workspace root.',
      diagnostics: [{ message: 'entryPath escapes the workspace root.' }],
    }
  }
  if (!/\.(tsx|jsx|ts|js)$/i.test(resolved)) {
    return {
      ok: false,
      error: 'entryPath must point to a .tsx, .jsx, .ts, or .js file.',
      diagnostics: [{ message: 'entryPath must point to a .tsx, .jsx, .ts, or .js file.' }],
    }
  }
  if (!existsSync(resolved)) {
    return {
      ok: false,
      error: `Module not found: ${cleanRel}`,
      diagnostics: [{ message: `Module not found: ${cleanRel}` }],
    }
  }

  const bunBuild = getBunBuild()
  if (bunBuild) {
    try {
      const result = await bunBuild({
        entrypoints: [resolved],
        target: 'browser',
        format: 'esm',
        minify: false,
        throw: false,
      })
      if (!result.success || result.outputs.length === 0) {
        const diagnostics: PluginCompileDiagnostic[] = (result.logs ?? []).map((log) => ({
          ...(typeof log.position?.line === 'number' ? { line: log.position.line } : {}),
          ...(typeof log.position?.column === 'number' ? { column: log.position.column } : {}),
          message: log.message ?? 'Bundle failed.',
        }))
        return {
          ok: false,
          error: formatDiagnosticsMessage(diagnostics, 'Bundle failed.'),
          diagnostics,
        }
      }
      return { ok: true, code: await result.outputs[0]!.text(), diagnostics: [] }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      return { ok: false, error: msg, diagnostics: [{ message: msg }] }
    }
  }

  try {
    const built = await esbuild({
      entryPoints: [resolved],
      bundle: true,
      format: 'esm',
      platform: 'browser',
      target: 'es2022',
      write: false,
      logLevel: 'silent',
    })
    const output = built.outputFiles[0]?.text
    if (output === undefined) {
      return {
        ok: false,
        error: 'esbuild produced no output.',
        diagnostics: [{ message: 'esbuild produced no output.' }],
      }
    }
    return { ok: true, code: output, diagnostics: [] }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    return { ok: false, error: msg, diagnostics: [{ message: msg }] }
  }
}

export class PluginHost {
  private workspaceRoot: string
  private plugins = new Map<string, LoadedPluginRecord>()
  private config: PluginConfig
  private gitStatusCache = new Map<string, GitStatusCacheEntry>()
  private gitStatusHits = 0
  private gitStatusMisses = 0
  private gitIndexWatcher: FSWatcher | null = null
  private watchedGitDir: string | null = null
  private closed = false

  constructor(workspaceRoot: string) {
    this.workspaceRoot = path.resolve(workspaceRoot)
    this.config = readPluginsConfig(this.workspaceRoot)
    this.ensureGitWatcher()
  }

  getCompileCacheStats(): { size: number; hits: number; misses: number } {
    return {
      size: compileCache.size,
      hits: compileCacheHits,
      misses: compileCacheMisses,
    }
  }

  clearCompileCache(): void {
    compileCache.clear()
    compileCacheHits = 0
    compileCacheMisses = 0
  }

  invalidateGitStatusCache(): void {
    this.gitStatusCache.clear()
  }

  getGitStatusCacheStats(): { hits: number; misses: number } {
    return {
      hits: this.gitStatusHits,
      misses: this.gitStatusMisses,
    }
  }

  close(): void {
    this.closed = true
    this.stopGitWatcher()
    this.gitStatusCache.clear()
  }

  private stopGitWatcher(): void {
    if (this.gitIndexWatcher) {
      try {
        this.gitIndexWatcher.close()
      } catch {
        /* ignore watcher close errors */
      }
      this.gitIndexWatcher = null
    }
    this.watchedGitDir = null
  }

  private ensureGitWatcher(): void {
    if (this.closed) return
    const indexPath = resolveGitIndexPath(this.workspaceRoot)
    const gitDir = indexPath ? path.dirname(indexPath) : null
    if (gitDir === this.watchedGitDir && this.gitIndexWatcher) return
    this.stopGitWatcher()
    if (!gitDir || !existsSync(gitDir)) return
    try {
      this.watchedGitDir = gitDir
      this.gitIndexWatcher = watch(gitDir, (_eventType, filename) => {
        if (this.closed || typeof filename !== 'string') return
        if (filename === 'index' || filename === 'HEAD') {
          this.invalidateGitStatusCache()
        }
      })
    } catch {
      /* .git directory might not be watchable in constrained environments */
    }
  }

  getHomePluginsDir(): string {
    if (env.PLUGINS_HOME_DIR.trim()) {
      return path.resolve(env.PLUGINS_HOME_DIR.trim())
    }
    return path.join(homedir(), '.semantic-canvas', 'plugins')
  }

  getWorkspacePluginsDir(): string {
    return path.join(this.workspaceRoot, '.canvas', 'plugins')
  }

  getContractText(rootOverride?: string): string {
    const root = path.resolve(rootOverride ?? this.workspaceRoot)
    const workspaceContract = path.join(root, '.canvas', 'plugin-contract.d.ts')
    if (existsSync(workspaceContract)) {
      return readFileSync(workspaceContract, 'utf8')
    }
    return existsSync(CONTRACT_FALLBACK_PATH) ? readFileSync(CONTRACT_FALLBACK_PATH, 'utf8') : ''
  }

  getConfig(): PluginConfig {
    this.config = readPluginsConfig(this.workspaceRoot)
    return {
      enabled: [...this.config.enabled],
      disabled: [...this.config.disabled],
    }
  }

  async reload(workspaceRoot?: string): Promise<PluginSummary[]> {
    this.stopGitWatcher()
    if (workspaceRoot) {
      const nextRoot = path.resolve(workspaceRoot)
      if (nextRoot !== this.workspaceRoot) {
        this.invalidateGitStatusCache()
      }
      this.workspaceRoot = nextRoot
    }
    this.ensureGitWatcher()
    this.config = readPluginsConfig(this.workspaceRoot)
    this.plugins.clear()

    const dirs: Array<{ dir: string; scope: 'workspace' | 'home' }> = [
      { dir: this.getHomePluginsDir(), scope: 'home' },
      { dir: this.getWorkspacePluginsDir(), scope: 'workspace' },
    ]

    for (const { dir, scope } of dirs) {
      if (!existsSync(dir)) continue
      let entries: Array<{ name: string; isFile: () => boolean }>
      try {
        entries = readdirSync(dir, { withFileTypes: true })
      } catch {
        continue
      }

      const files = entries
        .filter((e) => e.isFile() && /\.(ts|js|mts|mjs)$/i.test(e.name) && !e.name.endsWith('.d.ts'))
        .map((e) => e.name)
        .sort()

      for (const filename of files) {
        const absPath = path.join(dir, filename)
        const baseId = filename.replace(/\.(ts|js|mts|mjs)$/i, '')
        let source = ''
        try {
          source = readFileSync(absPath, 'utf8')
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err)
          this.plugins.set(baseId, {
            summary: {
              id: baseId,
              name: baseId,
              title: baseId,
              description: '',
              version: '0.0.0',
              contractVersion: '1.0',
              sourcePath: absPath,
              scope,
              category: extractCategory('', baseId),
              zone: resolvePluginZone(baseId, ''),
              enabled: isPluginEnabledInConfig(baseId, this.config),
              compileStatus: 'error',
              ok: false,
              error: message,
              diagnostics: [{ message }],
            },
            bundleJs: null,
            source: '',
          })
          continue
        }

        const metaSrc = pluginDefinitionSlice(source)
        const id = extractStringField(metaSrc, 'id') || baseId
        const name = extractStringField(metaSrc, 'name') || id
        const description = extractStringField(metaSrc, 'description') || ''
        const version = extractStringField(metaSrc, 'version') || '1.0.0'
        const contractVersion = extractStringField(metaSrc, 'contractVersion') || '1.0'
        const category = extractCategory(metaSrc, id)
        const zone = resolvePluginZone(id, metaSrc)
        const enabled = isPluginEnabledInConfig(id, this.config)

        const compiled = await compilePluginFileInMemory(absPath, source, this.workspaceRoot)
        if (compiled.ok && compiled.code !== undefined) {
          this.plugins.set(id, {
            summary: {
              id,
              name,
              title: name,
              description,
              version,
              contractVersion,
              sourcePath: absPath,
              scope,
              category,
              zone,
              enabled,
              compileStatus: 'ok',
              ok: true,
            },
            bundleJs: compiled.code,
            source,
          })
        } else {
          this.plugins.set(id, {
            summary: {
              id,
              name,
              title: name,
              description,
              version,
              contractVersion,
              sourcePath: absPath,
              scope,
              category,
              zone,
              enabled,
              compileStatus: 'error',
              ok: false,
              error: compiled.error ?? 'Compilation failed.',
              diagnostics: compiled.diagnostics,
            },
            bundleJs: null,
            source,
          })
        }
      }
    }

    return this.list()
  }

  async togglePlugin(id: string, enabled: boolean): Promise<{ config: PluginConfig; plugins: PluginSummary[] }> {
    const cleanId = validatePluginId(id)
    const current = this.getConfig()
    const nextEnabled = current.enabled.filter((item) => item !== cleanId)
    const nextDisabled = current.disabled.filter((item) => item !== cleanId)
    if (enabled) {
      nextEnabled.push(cleanId)
    } else {
      nextDisabled.push(cleanId)
    }
    this.config = await writePluginsConfig(this.workspaceRoot, {
      enabled: nextEnabled,
      disabled: nextDisabled,
    })

    for (const record of this.plugins.values()) {
      record.summary = {
        ...record.summary,
        enabled: isPluginEnabledInConfig(record.summary.id, this.config),
      }
    }

    return {
      config: this.getConfig(),
      plugins: this.list(),
    }
  }

  async writePlugin(
    rawId: string,
    code: string,
    enable?: boolean,
  ): Promise<{
    ok: boolean
    plugin?: PluginSummary
    config: PluginConfig
    plugins: PluginSummary[]
    error?: string
    diagnostics?: PluginCompileDiagnostic[]
  }> {
    const id = validatePluginId(rawId)
    const compiled = await compilePluginCodeInMemory(id, code, this.workspaceRoot)
    if (!compiled.ok) {
      return {
        ok: false,
        config: this.getConfig(),
        plugins: this.list(),
        error: compiled.error ?? `Failed to compile plugin "${id}".`,
        diagnostics: compiled.diagnostics,
      }
    }

    const pluginsDir = this.getWorkspacePluginsDir()
    const absPath = path.join(pluginsDir, `${id}.ts`)
    await flushFileToDisk(absPath, code)

    const current = this.getConfig()
    if (enable === true) {
      await writePluginsConfig(this.workspaceRoot, {
        enabled: [...current.enabled.filter((x) => x !== id), id],
        disabled: current.disabled.filter((x) => x !== id),
      })
    } else if (enable === false) {
      await writePluginsConfig(this.workspaceRoot, {
        enabled: current.enabled.filter((x) => x !== id),
        disabled: [...current.disabled.filter((x) => x !== id), id],
      })
    } else if (!current.enabled.includes(id) && !current.disabled.includes(id) && !OPT_IN_PLUGINS.has(id)) {
      await writePluginsConfig(this.workspaceRoot, {
        enabled: [...current.enabled, id],
        disabled: current.disabled,
      })
    }

    const plugins = await this.reload(this.workspaceRoot)
    const plugin = plugins.find((p) => p.id === id)
    return {
      ok: true,
      ...(plugin ? { plugin } : {}),
      config: this.getConfig(),
      plugins,
    }
  }

  async listWorkspaceFiles(): Promise<{ files: WorkspaceFileEntry[]; gitSyncEnabled: boolean }> {
    const config = this.getConfig()
    const gitSyncEnabled = isPluginEnabledInConfig('git-sync', config)
    const files: WorkspaceFileEntry[] = []

    const pushFile = (absPath: string, category: WorkspaceFileEntry['category']) => {
      if (!existsSync(absPath)) return
      try {
        const st = statSync(absPath)
        if (!st.isFile()) return
        const rel = path.relative(this.workspaceRoot, absPath).replace(/\\/g, '/')
        files.push({
          path: rel,
          category,
          size: st.size,
          lastModified: st.mtimeMs,
        })
      } catch {
        /* ignore unreadable file */
      }
    }

    const walkDir = (dir: string, category: WorkspaceFileEntry['category']) => {
      if (!existsSync(dir)) return
      try {
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, entry.name)
          if (entry.isDirectory()) {
            if (IGNORED_SCAN_DIRS.has(entry.name)) continue
            walkDir(full, category)
            continue
          }
          if (entry.isFile()) {
            pushFile(full, category)
          }
        }
      } catch {
        /* ignore unreadable dir */
      }
    }

    walkDir(path.join(this.workspaceRoot, 'design-system', 'artifacts'), 'artboard')
    pushFile(path.join(this.workspaceRoot, 'design-system', 'tokens.css'), 'token')
    pushFile(path.join(this.workspaceRoot, 'design-system', 'DESIGN.md'), 'doc')
    walkDir(path.join(this.workspaceRoot, 'design-system', 'components'), 'doc')
    walkDir(path.join(this.workspaceRoot, 'assets'), 'asset')
    walkDir(path.join(this.workspaceRoot, '.canvas', 'plugins'), 'plugin')

    if (gitSyncEnabled) {
      try {
        const rootKey = this.workspaceRoot
        const now = Date.now()
        const cached = this.gitStatusCache.get(rootKey)
        const indexPath = cached?.indexPath ?? resolveGitIndexPath(rootKey)
        const indexMtimeMs = readIndexMtimeMs(indexPath)
        let statusByRel: Map<string, 'M' | 'U' | 'A' | 'D'>

        if (cached && now < cached.expiresAt && cached.indexMtimeMs === indexMtimeMs) {
          this.gitStatusHits += 1
          statusByRel = cached.statusByRel
        } else {
          this.gitStatusMisses += 1
          const { stdout } = await execFileAsync('git', ['status', '--porcelain', '-uall'], {
            cwd: rootKey,
            timeout: 3000,
          })
          const parsed = new Map<string, 'M' | 'U' | 'A' | 'D'>()
          for (const line of stdout.split(/\r?\n/)) {
            if (line.length < 4) continue
            const code = line.slice(0, 2)
            const rawPath = line
              .slice(3)
              .trim()
              .replace(/^"(.*)"$/, '$1')
            const normalized = rawPath.includes(' -> ') ? rawPath.split(' -> ').pop()!.trim() : rawPath
            let badge: 'M' | 'U' | 'A' | 'D' | undefined
            if (code === '??') badge = 'U'
            else if (code.includes('A')) badge = 'A'
            else if (code.includes('D')) badge = 'D'
            else if (code.includes('M') || code.includes('R')) badge = 'M'
            if (badge) parsed.set(normalized, badge)
          }
          const refreshedIndexPath = resolveGitIndexPath(rootKey)
          this.gitStatusCache.set(rootKey, {
            statusByRel: parsed,
            expiresAt: Date.now() + GIT_STATUS_TTL_MS,
            indexPath: refreshedIndexPath,
            indexMtimeMs: readIndexMtimeMs(refreshedIndexPath),
          })
          this.ensureGitWatcher()
          statusByRel = parsed
        }
        for (const file of files) {
          const st = statusByRel.get(file.path)
          if (st) file.gitStatus = st
        }
      } catch {
        /* workspace might not be a git repo */
      }
    }

    files.sort((a, b) => a.path.localeCompare(b.path))
    return { files, gitSyncEnabled }
  }

  list(): PluginSummary[] {
    return [...this.plugins.values()].map((record) => record.summary)
  }

  get(id: string): LoadedPluginRecord | undefined {
    return this.plugins.get(id)
  }
}
