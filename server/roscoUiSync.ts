import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { flushFileToDisk } from '../packages/design-engine/src/fastIo.ts'

export const ROSCO_UI_SYNC_CSS_MARKER = '/* rosco:ui-theme source:rosco-ui-sync */'

export type RoscoTokenCategory = 'color' | 'radius' | 'shadow' | 'typography' | 'layout'

export interface RoscoTokenMapping {
  canvasToken: string
  appVar: string
  stylesBlock: 'root' | 'theme'
  category: RoscoTokenCategory
  previewVars?: readonly string[]
  pluginShellVar?: string
}

export const ROSCO_TOKEN_MAPPINGS: readonly RoscoTokenMapping[] = [
  // Surfaces & neutrals
  {
    canvasToken: '--color-paper',
    appVar: '--paper',
    stylesBlock: 'root',
    category: 'color',
    pluginShellVar: '--paper',
  },
  {
    canvasToken: '--color-canvas',
    appVar: '--canvas',
    stylesBlock: 'root',
    category: 'color',
    pluginShellVar: '--canvas',
  },
  {
    canvasToken: '--color-surface',
    appVar: '--surface',
    stylesBlock: 'root',
    category: 'color',
    previewVars: ['--surface', '--ui-surface-bg', '--ui-surface-elevated'],
    pluginShellVar: '--surface',
  },
  { canvasToken: '--color-sub', appVar: '--sub', stylesBlock: 'root', category: 'color', pluginShellVar: '--sub' },
  {
    canvasToken: '--color-paper-deep',
    appVar: '--paper-deep',
    stylesBlock: 'root',
    category: 'color',
    pluginShellVar: '--paper-deep',
  },
  { canvasToken: '--color-sidebar', appVar: '--sidebar', stylesBlock: 'root', category: 'color' },
  { canvasToken: '--color-dot', appVar: '--dot', stylesBlock: 'root', category: 'color' },

  // Ink hierarchy
  { canvasToken: '--color-ink', appVar: '--ink', stylesBlock: 'root', category: 'color', pluginShellVar: '--ink' },
  {
    canvasToken: '--color-ink-soft',
    appVar: '--ink-soft',
    stylesBlock: 'root',
    category: 'color',
    pluginShellVar: '--ink-soft',
  },
  {
    canvasToken: '--color-ink-faint',
    appVar: '--ink-faint',
    stylesBlock: 'root',
    category: 'color',
    pluginShellVar: '--ink-faint',
  },
  {
    canvasToken: '--color-ink-ghost',
    appVar: '--ink-ghost',
    stylesBlock: 'root',
    category: 'color',
    pluginShellVar: '--ink-ghost',
  },

  // Hairlines
  { canvasToken: '--color-line', appVar: '--line', stylesBlock: 'root', category: 'color', pluginShellVar: '--line' },
  {
    canvasToken: '--color-line-soft',
    appVar: '--line-soft',
    stylesBlock: 'root',
    category: 'color',
    previewVars: ['--line-soft', '--ui-border-color'],
    pluginShellVar: '--line-soft',
  },

  // Brand, semantic & code
  {
    canvasToken: '--color-brand',
    appVar: '--brand',
    stylesBlock: 'root',
    category: 'color',
    previewVars: ['--brand', '--ui-accent'],
    pluginShellVar: '--brand',
  },
  {
    canvasToken: '--color-accent-ink',
    appVar: '--accent-ink',
    stylesBlock: 'root',
    category: 'color',
    pluginShellVar: '--accent-ink',
  },
  {
    canvasToken: '--color-success',
    appVar: '--success',
    stylesBlock: 'root',
    category: 'color',
    pluginShellVar: '--success',
  },
  {
    canvasToken: '--color-success-ink',
    appVar: '--success-ink',
    stylesBlock: 'root',
    category: 'color',
    pluginShellVar: '--success-ink',
  },
  { canvasToken: '--color-success-on-ink', appVar: '--success-on-ink', stylesBlock: 'root', category: 'color' },
  {
    canvasToken: '--color-warning',
    appVar: '--warning',
    stylesBlock: 'root',
    category: 'color',
    pluginShellVar: '--warning',
  },
  {
    canvasToken: '--color-warning-ink',
    appVar: '--warning-ink',
    stylesBlock: 'root',
    category: 'color',
    pluginShellVar: '--warning-ink',
  },
  { canvasToken: '--color-glaze-ring', appVar: '--glaze-ring', stylesBlock: 'root', category: 'color' },
  { canvasToken: '--color-code', appVar: '--code', stylesBlock: 'root', category: 'color', pluginShellVar: '--code' },
  {
    canvasToken: '--color-code-ink',
    appVar: '--code-ink',
    stylesBlock: 'root',
    category: 'color',
    pluginShellVar: '--code-ink',
  },

  // Studio shell dimensions
  { canvasToken: '--container-rail', appVar: '--ui-rail-width', stylesBlock: 'root', category: 'layout' },
  { canvasToken: '--container-left-drawer', appVar: '--ui-left-drawer-width', stylesBlock: 'root', category: 'layout' },
  {
    canvasToken: '--container-right-drawer',
    appVar: '--ui-right-drawer-width',
    stylesBlock: 'root',
    category: 'layout',
  },

  // Radii (@theme inline + --ui-radius)
  {
    canvasToken: '--radius-tag',
    appVar: '--radius-tag',
    stylesBlock: 'theme',
    category: 'radius',
    pluginShellVar: '--radius-tag',
  },
  {
    canvasToken: '--radius-row',
    appVar: '--radius-row',
    stylesBlock: 'theme',
    category: 'radius',
    pluginShellVar: '--radius-row',
  },
  {
    canvasToken: '--radius-control',
    appVar: '--radius-control',
    stylesBlock: 'theme',
    category: 'radius',
    pluginShellVar: '--radius-control',
  },
  { canvasToken: '--radius-pill', appVar: '--radius-pill', stylesBlock: 'theme', category: 'radius' },
  { canvasToken: '--radius-card', appVar: '--radius-card', stylesBlock: 'theme', category: 'radius' },
  {
    canvasToken: '--radius-panel',
    appVar: '--radius-panel',
    stylesBlock: 'theme',
    category: 'radius',
    previewVars: ['--radius-panel', '--ui-radius'],
  },

  // Typography families & role sizes
  {
    canvasToken: '--font-ui',
    appVar: '--font-ui',
    stylesBlock: 'root',
    category: 'typography',
    pluginShellVar: '--font-ui',
  },
  { canvasToken: '--font-display', appVar: '--font-display', stylesBlock: 'root', category: 'typography' },
  { canvasToken: '--font-hero', appVar: '--font-hero', stylesBlock: 'root', category: 'typography' },
  {
    canvasToken: '--font-mono',
    appVar: '--font-mono',
    stylesBlock: 'root',
    category: 'typography',
    pluginShellVar: '--font-mono',
  },
  { canvasToken: '--text-micro', appVar: '--text-micro', stylesBlock: 'theme', category: 'typography' },
  { canvasToken: '--text-caption', appVar: '--text-caption', stylesBlock: 'theme', category: 'typography' },
  { canvasToken: '--text-label', appVar: '--text-label', stylesBlock: 'theme', category: 'typography' },
  { canvasToken: '--text-body', appVar: '--text-body', stylesBlock: 'theme', category: 'typography' },
  { canvasToken: '--text-copy', appVar: '--text-copy', stylesBlock: 'theme', category: 'typography' },
  { canvasToken: '--text-lead', appVar: '--text-lead', stylesBlock: 'theme', category: 'typography' },
  { canvasToken: '--text-heading', appVar: '--text-heading', stylesBlock: 'theme', category: 'typography' },
  { canvasToken: '--text-title', appVar: '--text-title', stylesBlock: 'theme', category: 'typography' },
  { canvasToken: '--text-display', appVar: '--text-display', stylesBlock: 'theme', category: 'typography' },

  // Ring & elevation shadows (focus halo stays reactive via color-mix + --ui-accent)
  { canvasToken: '--shadow-ring', appVar: '--shadow-ring', stylesBlock: 'root', category: 'shadow' },
  { canvasToken: '--shadow-ring-hover', appVar: '--shadow-ring-hover', stylesBlock: 'root', category: 'shadow' },
  { canvasToken: '--shadow-float', appVar: '--shadow-float', stylesBlock: 'root', category: 'shadow' },
  { canvasToken: '--shadow-pop', appVar: '--shadow-pop', stylesBlock: 'root', category: 'shadow' },
  { canvasToken: '--shadow-modal', appVar: '--shadow-modal', stylesBlock: 'root', category: 'shadow' },
]

export const ARTBOARD_COMPONENT_MAP: Readonly<Record<string, readonly string[]>> = {
  '01-foundations': ['src/styles.css'],
  '02-buttons-and-actions': [
    'src/components/ui/button.tsx',
    'src/components/ui/toolbar.tsx',
    'src/components/ui/segmented.tsx',
    'src/components/ui/chip.tsx',
    'src/components/ui/toggle-chip.tsx',
    'src/components/ui/kbd.tsx',
  ],
  '03-inputs-and-controls': [
    'src/components/ui/input.tsx',
    'src/components/ui/textarea.tsx',
    'src/components/ui/search-field.tsx',
    'src/components/ui/select.tsx',
    'src/components/ui/switch.tsx',
    'src/components/ui/checkbox.tsx',
    'src/components/ui/step-slider.tsx',
    'src/components/ui/progress.tsx',
    'src/components/ui/property-field.tsx',
  ],
  '04-feedback-and-overlays': [
    'src/components/ui/badge.tsx',
    'src/components/ui/avatar.tsx',
    'src/components/ui/callout.tsx',
    'src/components/ui/code-block.tsx',
    'src/components/ui/card.tsx',
    'src/components/ui/dropdown-menu.tsx',
    'src/components/ui/tooltip.tsx',
    'src/components/ui/toast.tsx',
  ],
  '05-navigation-and-bars': [
    'src/components/TopBar.tsx',
    'src/components/SessionHeaderControls.tsx',
    'src/components/ZoomControls.tsx',
    'src/components/SideRail.tsx',
  ],
  '06-studio-panels': [
    'src/components/ui/panel.tsx',
    'src/components/LayersPanel.tsx',
    'src/components/TokensPanel.tsx',
    'src/components/Inspector.tsx',
    'src/components/ActivityPanel.tsx',
    'src/components/PromptBar.tsx',
  ],
  '07-modals-and-dialogs': [
    'src/components/SettingsModal.tsx',
    'src/components/ui/modal.tsx',
    'src/components/CommandPalette.tsx',
    'src/components/ui/alert-dialog.tsx',
  ],
  '08-studio-workspace-composition': ['src/pages/CanvasPage.tsx', 'src/components/Stage.tsx'],
}

export interface RoscoTokenDiffItem {
  canvasToken: string
  appVar: string
  category: RoscoTokenCategory
  appValue: string
  canvasValue: string
}

export interface RoscoArtboardDiffItem {
  id: string
  file: string
  changedLines: number
  targetComponents: readonly string[]
}

export interface RoscoUiSyncStatus {
  workspaceRoot: string
  appRoot: string
  baselineRoot: string | null
  theme: string
  availableThemes: string[]
  previewActive: boolean
  canRevert: boolean
  lastSyncedAt: number | null
  tokenDiffs: RoscoTokenDiffItem[]
  artboardDiffs: RoscoArtboardDiffItem[]
  agentPrompt: string
}

export interface RoscoUiSyncResult {
  ok: boolean
  updatedTokens: RoscoTokenDiffItem[]
  updatedFiles: string[]
  artboardDiffs: RoscoArtboardDiffItem[]
  briefPath: string | null
  agentPrompt: string
  syncedAt: number
}

interface SyncBackupSnapshot {
  appRoot: string
  stylesCss: string
  pluginShellCss: string | null
  savedAt: number
}

let lastSyncBackup: SyncBackupSnapshot | null = null
let lastSyncedAt: number | null = null

function normalizeCssValue(raw: string): string {
  return raw
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '')
}

function extractDeclarations(blockBody: string): Map<string, string> {
  const out = new Map<string, string>()
  const cleaned = stripCssComments(blockBody)
  const declRe = /(--[a-z0-9-]+)\s*:\s*([^;]+);/gi
  let match: RegExpExecArray | null = declRe.exec(cleaned)
  while (match !== null) {
    const name = match[1]!.trim()
    const val = normalizeCssValue(match[2]!)
    if (name && val) {
      out.set(name, val)
    }
    match = declRe.exec(cleaned)
  }
  return out
}

function findCssBlockRange(
  css: string,
  selectorRe: RegExp,
): { start: number; bodyStart: number; bodyEnd: number } | null {
  const match = selectorRe.exec(css)
  if (!match) return null
  const openBrace = css.indexOf('{', match.index)
  if (openBrace < 0) return null
  let depth = 0
  let inComment = false
  let quote: '"' | "'" | null = null
  for (let i = openBrace; i < css.length; i += 1) {
    const ch = css[i]!
    const next = css[i + 1]
    if (inComment) {
      if (ch === '*' && next === '/') {
        inComment = false
        i += 1
      }
      continue
    }
    if (quote !== null) {
      if (ch === '\\') {
        i += 1
      } else if (ch === quote) {
        quote = null
      }
      continue
    }
    if (ch === '/' && next === '*') {
      inComment = true
      i += 1
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      continue
    }
    if (ch === '{') {
      depth += 1
    } else if (ch === '}') {
      depth -= 1
      if (depth === 0) {
        return { start: match.index, bodyStart: openBrace + 1, bodyEnd: i }
      }
    }
  }
  return null
}

export function parseCanvasTokens(
  tokensCss: string,
  theme = 'default',
): { tokens: Map<string, string>; availableThemes: string[] } {
  const tokens = new Map<string, string>()
  const themeSet = new Set<string>(['default'])

  const rootRange = findCssBlockRange(tokensCss, /:root\s*\{/)
  if (rootRange) {
    const rootBody = tokensCss.slice(rootRange.bodyStart, rootRange.bodyEnd)
    for (const [k, v] of extractDeclarations(rootBody)) {
      tokens.set(k, v)
    }
  }

  const themeSelectorRe = /\[data-(?:rosco-)?theme=['"]([a-z0-9-]+)['"]\]\s*\{/gi
  let themeMatch: RegExpExecArray | null = themeSelectorRe.exec(tokensCss)
  while (themeMatch !== null) {
    const name = themeMatch[1]!.trim()
    if (name) {
      themeSet.add(name)
      if (theme !== 'default' && name === theme) {
        const range = findCssBlockRange(
          tokensCss.slice(themeMatch.index),
          /^\[data-(?:rosco-)?theme=['"][a-z0-9-]+['"]\]\s*\{/i,
        )
        if (range) {
          const body = tokensCss.slice(themeMatch.index + range.bodyStart, themeMatch.index + range.bodyEnd)
          for (const [k, v] of extractDeclarations(body)) {
            tokens.set(k, v)
          }
        }
      }
    }
    themeMatch = themeSelectorRe.exec(tokensCss)
  }

  return { tokens, availableThemes: [...themeSet] }
}

export function readAppLightTokens(stylesCss: string): {
  root: Map<string, string>
  theme: Map<string, string>
} {
  const rootRange = findCssBlockRange(stylesCss, /(?:^|\n):root\s*\{/)
  const themeRange = findCssBlockRange(stylesCss, /@theme\s+inline\s*\{/)
  return {
    root: rootRange ? extractDeclarations(stylesCss.slice(rootRange.bodyStart, rootRange.bodyEnd)) : new Map(),
    theme: themeRange ? extractDeclarations(stylesCss.slice(themeRange.bodyStart, themeRange.bodyEnd)) : new Map(),
  }
}

export function resolveBaselineRoot(workspaceRoot: string): string | null {
  const resolved = path.resolve(workspaceRoot)
  const parent = path.dirname(resolved)
  for (const candidateName of ['rosco-original', 'rosco-ui-original', 'rosco-baseline']) {
    const candidate = path.join(parent, candidateName)
    if (candidate !== resolved && existsSync(path.join(candidate, 'design-system', 'artifacts'))) {
      return candidate
    }
  }
  return null
}

function countLineDiff(a: string, b: string): number {
  const linesA = a.replace(/\r\n/g, '\n').split('\n')
  const linesB = b.replace(/\r\n/g, '\n').split('\n')
  const maxLen = Math.max(linesA.length, linesB.length)
  let changed = 0
  for (let i = 0; i < maxLen; i += 1) {
    if ((linesA[i] ?? '') !== (linesB[i] ?? '')) {
      changed += 1
    }
  }
  return changed
}

function stripFrameThemeAttr(html: string): string {
  return html.replace(/(<html\b[^>]*?)\s+data-rosco-theme\s*=\s*["'][a-z0-9-]+["']/i, '$1')
}

export function computeArtboardDiffs(workspaceRoot: string, baselineRoot: string | null): RoscoArtboardDiffItem[] {
  if (!baselineRoot) return []
  const currentDir = path.join(path.resolve(workspaceRoot), 'design-system', 'artifacts')
  const baseDir = path.join(path.resolve(baselineRoot), 'design-system', 'artifacts')
  if (!existsSync(currentDir) || !existsSync(baseDir)) return []

  const diffs: RoscoArtboardDiffItem[] = []
  const files = readdirSync(currentDir)
    .filter((f) => f.endsWith('.html'))
    .sort()

  for (const file of files) {
    const curPath = path.join(currentDir, file)
    const basePath = path.join(baseDir, file)
    const curHtml = stripFrameThemeAttr(readFileSync(curPath, 'utf8'))
    const baseHtml = existsSync(basePath) ? stripFrameThemeAttr(readFileSync(basePath, 'utf8')) : ''
    if (curHtml === baseHtml) continue
    const id = file.replace(/\.html$/i, '')
    diffs.push({
      id,
      file: `design-system/artifacts/${file}`,
      changedLines: countLineDiff(baseHtml, curHtml),
      targetComponents: ARTBOARD_COMPONENT_MAP[id] ?? ['src/components/'],
    })
  }
  return diffs
}

function formatPanelOpacityPercent(raw: string | undefined): string {
  if (!raw) return '74%'
  const trimmed = raw.trim()
  if (trimmed.endsWith('%')) {
    const n = Number.parseFloat(trimmed.slice(0, -1))
    if (Number.isFinite(n)) return `${Math.max(0, Math.min(100, Math.round(n)))}%`
  }
  const num = Number.parseFloat(trimmed)
  if (!Number.isFinite(num)) return '74%'
  const pct = num <= 1 ? num * 100 : num
  return `${Math.max(0, Math.min(100, Math.round(pct)))}%`
}

export function buildLivePreviewCss(canvasTokens: ReadonlyMap<string, string>, theme = 'default'): string {
  const rootLines: string[] = []
  const emitted = new Set<string>()

  const pushVar = (name: string, value: string): void => {
    if (!value || emitted.has(name)) return
    emitted.add(name)
    rootLines.push(`  ${name}: ${value};`)
  }

  for (const mapping of ROSCO_TOKEN_MAPPINGS) {
    const val = canvasTokens.get(mapping.canvasToken)
    if (!val) continue
    const targets = mapping.previewVars ?? [mapping.appVar]
    for (const target of targets) {
      pushVar(target, val)
    }
  }

  // Preserve Rosco's frosted-glass panel blur when html[data-ui-theme-active] is set
  // (src/styles.css otherwise falls back to --ui-backdrop-blur: 0px).
  const backdropBlur = canvasTokens.get('--ui-backdrop-blur') ?? canvasTokens.get('--blur-panel') ?? '20px'
  const panelOpacityPct = formatPanelOpacityPercent(canvasTokens.get('--opacity-panel'))
  pushVar('--ui-backdrop-blur', backdropBlur)

  const slotRules: string[] = [
    `html[data-ui-theme-active]:not(.dark) :is(
  [data-panel-root],
  [data-slot="panel"],
  [data-slot="layers-panel"],
  [data-slot="inspector"],
  [data-slot="activity-panel"],
  [data-slot="side-rail"],
  [data-slot="toolbar"],
  [data-slot="bar-pill"],
  [data-slot="top-bar"][data-variant="docked"],
  [data-slot="copilot-overlay"]:not([data-variant="floating-turn"])
) {
  background-color: color-mix(in srgb, var(--ui-surface-elevated, var(--surface)) ${panelOpacityPct}, transparent) !important;
  -webkit-backdrop-filter: blur(var(--ui-backdrop-blur)) saturate(160%) !important;
  backdrop-filter: blur(var(--ui-backdrop-blur)) saturate(160%) !important;
}`,
    `html[data-ui-theme-active]:not(.dark) :is(
  [data-panel-root] [data-slot="panel-header"],
  [data-slot="prompt-bar"]
) {
  background-color: transparent !important;
}`,
  ]
  const rRow = canvasTokens.get('--radius-row')
  const rControl = canvasTokens.get('--radius-control')
  const rPill = canvasTokens.get('--radius-pill')
  const rCard = canvasTokens.get('--radius-card')
  const rModal = canvasTokens.get('--radius-modal')

  if (rRow) {
    slotRules.push(
      `[data-slot="button"], [data-slot="toolbar-button"], [data-slot="segmented-item"] {\n  border-radius: ${rRow};\n}`,
    )
  }
  if (rControl) {
    slotRules.push(
      `[data-slot="select-trigger"], [data-slot="search-field"], [data-slot="dropdown-menu-item"] {\n  border-radius: ${rControl};\n}`,
    )
  }
  if (rPill) {
    slotRules.push(
      `[data-slot="bar-pill"], [data-slot="card"], [data-slot="settings-card"] {\n  border-radius: ${rPill};\n}`,
    )
  }
  if (rCard) {
    slotRules.push(`[data-slot="dropdown-menu-content"], [data-slot="select-content"] {\n  border-radius: ${rCard};\n}`)
  }
  if (rModal) {
    slotRules.push(`[data-slot="modal"] {\n  border-radius: ${rModal};\n}`)
  }

  return [
    ROSCO_UI_SYNC_CSS_MARKER,
    `/* Theme: ${theme} */`,
    ':root:not(.dark) {',
    ...rootLines,
    '}',
    ...(slotRules.length > 0 ? ['', ...slotRules] : []),
    '',
  ].join('\n')
}

export function buildAgentSyncPrompt(
  workspaceRoot: string,
  baselineRoot: string | null,
  tokenDiffs: readonly RoscoTokenDiffItem[],
  artboardDiffs: readonly RoscoArtboardDiffItem[],
): string {
  const lines: string[] = [`Sync my Rosco UI design changes from ${workspaceRoot} into semantic-canvas:`, '']
  if (tokenDiffs.length > 0) {
    lines.push(`Token updates (${tokenDiffs.length}):`)
    for (const d of tokenDiffs.slice(0, 12)) {
      lines.push(`- ${d.appVar}: ${d.appValue} -> ${d.canvasValue}`)
    }
    if (tokenDiffs.length > 12) {
      lines.push(`- ...and ${tokenDiffs.length - 12} more in design-system/tokens.css`)
    }
    lines.push('')
  }
  if (artboardDiffs.length > 0) {
    lines.push(
      `Edited artboards${baselineRoot ? ` (compared against ${baselineRoot})` : ''} (${artboardDiffs.length}):`,
    )
    for (const a of artboardDiffs) {
      lines.push(`- ${a.file} (~${a.changedLines} changed lines) -> update ${a.targetComponents.join(', ')}`)
    }
    lines.push('')
    lines.push(
      'Inspect the HTML/CSS diff between rosco-original and rosco-ui for the listed artboards, port the structural/styling changes into the mapped React components while preserving Radix accessibility and existing data-slot hooks, then run bun run verify:fast.',
    )
  } else {
    lines.push('No structural artboard HTML edits detected beyond design tokens.')
  }
  return lines.join('\n')
}

function replaceVarInCssBlock(css: string, selectorRe: RegExp, varName: string, nextValue: string): string {
  const range = findCssBlockRange(css, selectorRe)
  if (!range) return css
  const body = css.slice(range.bodyStart, range.bodyEnd)
  const escaped = varName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const declRe = new RegExp(`(^|\\n)([ \\t]*${escaped}\\s*:\\s*)([^;]+)(;)`, 'm')
  if (!declRe.test(body)) return css
  const nextBody = body.replace(declRe, (_full, lead: string, prefix: string, _oldVal: string, semi: string) => {
    return `${lead}${prefix}${nextValue}${semi}`
  })
  return css.slice(0, range.bodyStart) + nextBody + css.slice(range.bodyEnd)
}

export function applyTokenDiffsToStylesCss(
  stylesCss: string,
  canvasTokens: ReadonlyMap<string, string>,
): { css: string; applied: RoscoTokenDiffItem[] } {
  const current = readAppLightTokens(stylesCss)
  let nextCss = stylesCss
  const applied: RoscoTokenDiffItem[] = []

  for (const mapping of ROSCO_TOKEN_MAPPINGS) {
    const canvasVal = canvasTokens.get(mapping.canvasToken)
    if (!canvasVal) continue
    const appMap = mapping.stylesBlock === 'root' ? current.root : current.theme
    const appVal = appMap.get(mapping.appVar)
    if (!appVal || normalizeCssValue(appVal) === normalizeCssValue(canvasVal)) continue

    const selectorRe = mapping.stylesBlock === 'root' ? /(?:^|\n):root\s*\{/ : /@theme\s+inline\s*\{/
    const updated = replaceVarInCssBlock(nextCss, selectorRe, mapping.appVar, canvasVal)
    if (updated !== nextCss) {
      nextCss = updated
      applied.push({
        canvasToken: mapping.canvasToken,
        appVar: mapping.appVar,
        category: mapping.category,
        appValue: appVal,
        canvasValue: canvasVal,
      })
    }
  }

  // Keep --ui-radius aligned with --radius-panel when --radius-panel changed
  const panelRadius = canvasTokens.get('--radius-panel')
  if (
    panelRadius &&
    current.root.get('--ui-radius') &&
    normalizeCssValue(current.root.get('--ui-radius')!) !== normalizeCssValue(panelRadius)
  ) {
    nextCss = replaceVarInCssBlock(nextCss, /(?:^|\n):root\s*\{/, '--ui-radius', panelRadius)
  }

  return { css: nextCss, applied }
}

export function applyTokenDiffsToPluginShellCss(
  pluginShellTs: string,
  canvasTokens: ReadonlyMap<string, string>,
): { content: string; changed: boolean } {
  let next = pluginShellTs
  for (const mapping of ROSCO_TOKEN_MAPPINGS) {
    if (!mapping.pluginShellVar) continue
    const canvasVal = canvasTokens.get(mapping.canvasToken)
    if (!canvasVal) continue
    next = replaceVarInCssBlock(next, /:root\s*\{/, mapping.pluginShellVar, canvasVal)
  }
  return { content: next, changed: next !== pluginShellTs }
}

export function computeRoscoUiSyncStatus(input: {
  workspaceRoot: string
  appRoot: string
  previewCss: string
  theme?: string
}): RoscoUiSyncStatus {
  const workspaceRoot = path.resolve(input.workspaceRoot)
  const appRoot = path.resolve(input.appRoot)
  const theme = (input.theme ?? 'default').trim() || 'default'
  const tokensPath = path.join(workspaceRoot, 'design-system', 'tokens.css')
  const stylesPath = path.join(appRoot, 'src', 'styles.css')

  const tokensCss = existsSync(tokensPath) ? readFileSync(tokensPath, 'utf8') : ''
  const stylesCss = existsSync(stylesPath) ? readFileSync(stylesPath, 'utf8') : ''

  const { tokens: canvasTokens, availableThemes } = parseCanvasTokens(tokensCss, theme)
  const appTokens = readAppLightTokens(stylesCss)
  const tokenDiffs: RoscoTokenDiffItem[] = []

  for (const mapping of ROSCO_TOKEN_MAPPINGS) {
    const canvasVal = canvasTokens.get(mapping.canvasToken)
    if (!canvasVal) continue
    const appVal = (mapping.stylesBlock === 'root' ? appTokens.root : appTokens.theme).get(mapping.appVar)
    if (!appVal) continue
    if (normalizeCssValue(appVal) !== normalizeCssValue(canvasVal)) {
      tokenDiffs.push({
        canvasToken: mapping.canvasToken,
        appVar: mapping.appVar,
        category: mapping.category,
        appValue: appVal,
        canvasValue: canvasVal,
      })
    }
  }

  const baselineRoot = resolveBaselineRoot(workspaceRoot)
  const artboardDiffs = computeArtboardDiffs(workspaceRoot, baselineRoot)
  const previewActive = input.previewCss.includes(ROSCO_UI_SYNC_CSS_MARKER)

  return {
    workspaceRoot,
    appRoot,
    baselineRoot,
    theme,
    availableThemes,
    previewActive,
    canRevert: lastSyncBackup !== null && lastSyncBackup.appRoot === appRoot,
    lastSyncedAt,
    tokenDiffs,
    artboardDiffs,
    agentPrompt: buildAgentSyncPrompt(workspaceRoot, baselineRoot, tokenDiffs, artboardDiffs),
  }
}

export async function syncCanvasToRoscoApp(input: {
  workspaceRoot: string
  appRoot: string
  theme?: string
}): Promise<RoscoUiSyncResult> {
  const workspaceRoot = path.resolve(input.workspaceRoot)
  const appRoot = path.resolve(input.appRoot)
  const theme = (input.theme ?? 'default').trim() || 'default'

  const tokensPath = path.join(workspaceRoot, 'design-system', 'tokens.css')
  const stylesPath = path.join(appRoot, 'src', 'styles.css')
  const pluginShellPath = path.join(appRoot, 'src', 'lib', 'pluginShellCss.ts')

  if (!existsSync(tokensPath)) {
    throw new Error(`Canvas tokens file not found at ${tokensPath}`)
  }
  if (!existsSync(stylesPath)) {
    throw new Error(`Rosco app styles not found at ${stylesPath}`)
  }

  const tokensCss = readFileSync(tokensPath, 'utf8')
  const stylesCss = readFileSync(stylesPath, 'utf8')
  const pluginShellCss = existsSync(pluginShellPath) ? readFileSync(pluginShellPath, 'utf8') : null

  const { tokens: canvasTokens } = parseCanvasTokens(tokensCss, theme)
  const { css: nextStylesCss, applied } = applyTokenDiffsToStylesCss(stylesCss, canvasTokens)
  const updatedFiles: string[] = []

  if (applied.length > 0 && nextStylesCss !== stylesCss) {
    lastSyncBackup = {
      appRoot,
      stylesCss,
      pluginShellCss,
      savedAt: Date.now(),
    }
    await flushFileToDisk(stylesPath, nextStylesCss)
    updatedFiles.push('src/styles.css')

    if (pluginShellCss !== null) {
      const shellOut = applyTokenDiffsToPluginShellCss(pluginShellCss, canvasTokens)
      if (shellOut.changed) {
        await flushFileToDisk(pluginShellPath, shellOut.content)
        updatedFiles.push('src/lib/pluginShellCss.ts')
      }
    }
  }

  const baselineRoot = resolveBaselineRoot(workspaceRoot)
  const artboardDiffs = computeArtboardDiffs(workspaceRoot, baselineRoot)
  const agentPrompt = buildAgentSyncPrompt(workspaceRoot, baselineRoot, applied, artboardDiffs)

  let briefPath: string | null = null
  if (artboardDiffs.length > 0) {
    briefPath = path.join(workspaceRoot, '.canvas', 'component-sync-brief.md')
    await flushFileToDisk(briefPath, `# Rosco UI Component Sync Brief\n\n${agentPrompt}\n`)
  }

  lastSyncedAt = Date.now()

  return {
    ok: true,
    updatedTokens: applied,
    updatedFiles,
    artboardDiffs,
    briefPath,
    agentPrompt,
    syncedAt: lastSyncedAt,
  }
}

export async function revertLastRoscoUiSync(appRoot: string): Promise<{ ok: boolean; restoredFiles: string[] }> {
  const resolvedAppRoot = path.resolve(appRoot)
  if (!lastSyncBackup || lastSyncBackup.appRoot !== resolvedAppRoot) {
    throw new Error('No previous sync backup available to revert.')
  }
  const restoredFiles: string[] = []
  const stylesPath = path.join(resolvedAppRoot, 'src', 'styles.css')
  await flushFileToDisk(stylesPath, lastSyncBackup.stylesCss)
  restoredFiles.push('src/styles.css')

  if (lastSyncBackup.pluginShellCss !== null) {
    const pluginShellPath = path.join(resolvedAppRoot, 'src', 'lib', 'pluginShellCss.ts')
    await flushFileToDisk(pluginShellPath, lastSyncBackup.pluginShellCss)
    restoredFiles.push('src/lib/pluginShellCss.ts')
  }

  lastSyncBackup = null
  return { ok: true, restoredFiles }
}
