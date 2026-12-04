import { createHash } from 'node:crypto'
import { existsSync, readFileSync, rmSync, statSync, watch, type FSWatcher } from 'node:fs'
import path from 'node:path'
import { flushFileToDisk } from '../packages/design-engine/src/index.ts'
import { MAX_UI_THEME_BYTES as SHARED_MAX_UI_THEME_BYTES, sanitizeUiThemeCss } from '../shared/uiThemeSanitize.ts'

export const MAX_UI_THEME_BYTES = SHARED_MAX_UI_THEME_BYTES
export const UI_THEME_RELATIVE_PATH = '.canvas/ui-theme.css'

const WATCH_DEBOUNCE_MS = 40

export interface UiThemeState {
  exists: boolean
  css: string
  path: string
  updatedAt: number | null
  hash: string | null
}

export function uiThemePath(workspaceRoot: string): string {
  return path.join(path.resolve(workspaceRoot), '.canvas', 'ui-theme.css')
}

export function computeUiThemeHash(css: string): string {
  return createHash('sha256').update(css, 'utf8').digest('hex')
}

function emptyUiThemeState(): UiThemeState {
  return {
    exists: false,
    css: '',
    path: UI_THEME_RELATIVE_PATH,
    updatedAt: null,
    hash: null,
  }
}

function validateUiThemeCss(css: unknown): asserts css is string {
  if (typeof css !== 'string') {
    throw new Error('UI theme CSS must be a string.')
  }
  const byteLength = Buffer.byteLength(css, 'utf8')
  if (byteLength > MAX_UI_THEME_BYTES) {
    throw new Error(`UI theme CSS exceeds ${MAX_UI_THEME_BYTES} byte limit (${byteLength} bytes).`)
  }
}

/**
 * Passively read `<workspaceRoot>/.canvas/ui-theme.css` without ever creating
 * `.canvas/` or `ui-theme.css` when absent.
 */
export function readUiTheme(workspaceRoot: string): UiThemeState {
  const filePath = uiThemePath(workspaceRoot)
  if (!existsSync(filePath)) {
    return emptyUiThemeState()
  }
  try {
    const stat = statSync(filePath)
    if (!stat.isFile()) {
      return emptyUiThemeState()
    }
    const rawCss = readFileSync(filePath, 'utf8')
    const sanitized = sanitizeUiThemeCss(rawCss)
    return {
      exists: true,
      css: sanitized.css,
      path: UI_THEME_RELATIVE_PATH,
      updatedAt: Math.round(stat.mtimeMs),
      hash: computeUiThemeHash(sanitized.css),
    }
  } catch {
    return emptyUiThemeState()
  }
}

export async function writeUiTheme(workspaceRoot: string, css: string): Promise<UiThemeState> {
  validateUiThemeCss(css)
  if (css.trim() === '') {
    return deleteUiTheme(workspaceRoot)
  }
  const sanitized = sanitizeUiThemeCss(css)
  const filePath = uiThemePath(workspaceRoot)
  await flushFileToDisk(filePath, sanitized.css)
  return readUiTheme(workspaceRoot)
}

export function deleteUiTheme(workspaceRoot: string): UiThemeState {
  const filePath = uiThemePath(workspaceRoot)
  if (existsSync(filePath)) {
    rmSync(filePath, { force: true })
  }
  return emptyUiThemeState()
}

export class UiThemeWatcher {
  private workspaceRoot = ''
  private lastHash: string | null = null
  private debounceTimer: ReturnType<typeof setTimeout> | null = null
  private watcher: FSWatcher | null = null
  private watchingCanvasDir = false
  private closed = false
  private readonly onChange: (state: UiThemeState) => void

  constructor(onChange: (state: UiThemeState) => void) {
    this.onChange = onChange
  }

  attach(workspaceRoot: string): void {
    this.stopWatcher()
    this.closed = false
    this.workspaceRoot = path.resolve(workspaceRoot)
    this.lastHash = readUiTheme(this.workspaceRoot).hash
    this.startWatcher()
  }

  getState(): UiThemeState {
    if (!this.workspaceRoot) return emptyUiThemeState()
    return readUiTheme(this.workspaceRoot)
  }

  async write(css: string): Promise<UiThemeState> {
    if (!this.workspaceRoot) {
      throw new Error('UiThemeWatcher is not attached to a workspace.')
    }
    validateUiThemeCss(css)
    if (css.trim() === '') {
      return this.reset()
    }
    const prevHash = this.lastHash
    this.lastHash = computeUiThemeHash(css)
    try {
      const next = await writeUiTheme(this.workspaceRoot, css)
      this.lastHash = next.hash
      if (!this.watchingCanvasDir) {
        this.startWatcher()
      }
      return next
    } catch (err) {
      this.lastHash = prevHash
      throw err
    }
  }

  reset(): UiThemeState {
    if (!this.workspaceRoot) return emptyUiThemeState()
    this.lastHash = null
    return deleteUiTheme(this.workspaceRoot)
  }

  close(): void {
    this.closed = true
    this.stopWatcher()
  }

  private stopWatcher(): void {
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer)
      this.debounceTimer = null
    }
    if (this.watcher) {
      try {
        this.watcher.close()
      } catch {
        /* ignore watcher close error */
      }
      this.watcher = null
    }
    this.watchingCanvasDir = false
  }

  private startWatcher(): void {
    if (this.closed || !this.workspaceRoot || !existsSync(this.workspaceRoot)) return
    this.stopWatcher()
    const canvasDir = path.join(this.workspaceRoot, '.canvas')
    if (existsSync(canvasDir)) {
      this.watchingCanvasDir = true
      try {
        this.watcher = watch(canvasDir, (_eventType, filename) => {
          const name = typeof filename === 'string' ? filename : ''
          if (name && name !== 'ui-theme.css') return
          this.scheduleCheck()
        })
        this.watcher.on('error', () => {
          /* ignore transient fs.watch errors */
        })
      } catch {
        this.watchingCanvasDir = false
      }
      return
    }

    this.watchingCanvasDir = false
    try {
      this.watcher = watch(this.workspaceRoot, (_eventType, filename) => {
        const name = typeof filename === 'string' ? filename : ''
        if (name && name !== '.canvas') return
        if (existsSync(canvasDir)) {
          this.startWatcher()
          this.scheduleCheck()
        }
      })
      this.watcher.on('error', () => {
        /* ignore transient fs.watch errors */
      })
    } catch {
      /* ignore watch setup failure on missing/ephemeral directory */
    }
  }

  private scheduleCheck(): void {
    if (this.closed) return
    if (this.debounceTimer !== null) clearTimeout(this.debounceTimer)
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null
      if (this.closed || !this.workspaceRoot) return
      const next = readUiTheme(this.workspaceRoot)
      if (next.hash !== this.lastHash) {
        this.lastHash = next.hash
        this.onChange(next)
      }
    }, WATCH_DEBOUNCE_MS)
    if (typeof this.debounceTimer.unref === 'function') {
      this.debounceTimer.unref()
    }
  }
}
