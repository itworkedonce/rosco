import { afterEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { renderPreviewDocument } from '../packages/design-engine/src/renderer.ts'
import { sanitizeUiThemeCss } from '../shared/uiThemeSanitize.ts'
import {
  ROSCO_UI_SYNC_CSS_MARKER,
  applyTokenDiffsToPluginShellCss,
  applyTokenDiffsToStylesCss,
  buildLivePreviewCss,
  computeRoscoUiSyncStatus,
  parseCanvasTokens,
  revertLastRoscoUiSync,
  syncCanvasToRoscoApp,
} from '../server/roscoUiSync.ts'

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

describe('roscoUiSync', () => {
  it('parses default and themed canvas tokens', () => {
    const css = `
      :root {
        --color-paper: #fdfdfd;
        --color-brand: #0177d3;
        --radius-panel: 14px;
      }
      [data-rosco-theme='warm'] {
        --color-paper: #faf6f0;
        --color-brand: #c2410c;
      }
    `
    const def = parseCanvasTokens(css, 'default')
    expect(def.availableThemes).toEqual(['default', 'warm'])
    expect(def.tokens.get('--color-paper')).toBe('#fdfdfd')
    expect(def.tokens.get('--color-brand')).toBe('#0177d3')

    const warm = parseCanvasTokens(css, 'warm')
    expect(warm.tokens.get('--color-paper')).toBe('#faf6f0')
    expect(warm.tokens.get('--color-brand')).toBe('#c2410c')
    expect(warm.tokens.get('--radius-panel')).toBe('14px')
  })

  it('builds sanitized live preview CSS with studio chrome variables and slot radii', () => {
    const tokens = new Map<string, string>([
      ['--color-surface', '#fffcf8'],
      ['--color-brand', '#7c3aed'],
      ['--radius-panel', '10px'],
      ['--radius-row', '5px'],
    ])
    const previewCss = buildLivePreviewCss(tokens, 'default')
    expect(previewCss).toContain(ROSCO_UI_SYNC_CSS_MARKER)
    expect(previewCss).toContain('--brand: #7c3aed;')
    expect(previewCss).toContain('--ui-accent: #7c3aed;')
    expect(previewCss).toContain('--ui-radius: 10px;')
    expect(previewCss).toContain('--ui-backdrop-blur: 20px;')
    expect(previewCss).toContain('backdrop-filter: blur(var(--ui-backdrop-blur)) saturate(160%) !important;')
    expect(previewCss).toContain(
      'color-mix(in srgb, var(--ui-surface-elevated, var(--surface)) 74%, transparent) !important',
    )
    expect(previewCss).not.toContain('prefers-reduced-transparency')
    expect(previewCss).toContain('[data-slot="button"]')

    const customGlass = buildLivePreviewCss(
      new Map([
        ['--opacity-panel', '0.62'],
        ['--ui-backdrop-blur', '28px'],
      ]),
      'default',
    )
    expect(customGlass).toContain('--ui-backdrop-blur: 28px;')
    expect(customGlass).toContain('color-mix(in srgb, var(--ui-surface-elevated, var(--surface)) 62%, transparent)')

    const sanitized = sanitizeUiThemeCss(previewCss)
    expect(sanitized.modified).toBe(false)
    expect(sanitized.warnings).toEqual([])
  })

  it('applies light token diffs to styles.css without touching dark mode', () => {
    const styles = `
@theme inline {
  --radius-row: 7px;
  --radius-panel: 14px;
  --text-body: 12.5px;
}

:root {
  --paper: #fdfdfd;
  --brand: #0177d3;
  --ui-radius: 14px;
}

.dark {
  --paper: #141414;
  --brand: #3a9bef;
}
`
    const canvasTokens = new Map<string, string>([
      ['--color-paper', '#fafafa'],
      ['--color-brand', '#7c3aed'],
      ['--radius-row', '5px'],
      ['--radius-panel', '10px'],
    ])

    const { css, applied } = applyTokenDiffsToStylesCss(styles, canvasTokens)
    expect(applied.map((a) => a.appVar)).toEqual(['--paper', '--brand', '--radius-row', '--radius-panel'])
    expect(css).toContain('--paper: #fafafa;')
    expect(css).toContain('--brand: #7c3aed;')
    expect(css).toContain('--radius-row: 5px;')
    expect(css).toContain('--radius-panel: 10px;')
    expect(css).toContain('--ui-radius: 10px;')
    expect(css).toContain('.dark {\n  --paper: #141414;\n  --brand: #3a9bef;\n}')
  })

  it('syncs tokens to app files, detects sibling rosco-original artboard diffs, and reverts cleanly', async () => {
    const root = makeTempDir('rosco-ui-sync-')
    const ws = path.join(root, 'rosco-ui')
    const base = path.join(root, 'rosco-original')
    const app = path.join(root, 'semantic-canvas')

    mkdirSync(path.join(ws, 'design-system', 'artifacts'), { recursive: true })
    mkdirSync(path.join(base, 'design-system', 'artifacts'), { recursive: true })
    mkdirSync(path.join(app, 'src', 'lib'), { recursive: true })

    writeFileSync(
      path.join(ws, 'design-system', 'tokens.css'),
      `:root {\n  --color-brand: #6d28d9;\n  --radius-row: 6px;\n}\n`,
    )
    writeFileSync(path.join(base, 'design-system', 'artifacts', '02-buttons-and-actions.html'), '<div>old</div>\n')
    writeFileSync(path.join(ws, 'design-system', 'artifacts', '02-buttons-and-actions.html'), '<div>new button</div>\n')

    const originalStyles = `@theme inline {\n  --radius-row: 7px;\n}\n\n:root {\n  --brand: #0177d3;\n}\n`
    const originalPluginShell = `export const PLUGIN_SHELL_CSS = \`\n:root {\n  --brand: #0177d3;\n  --radius-row: 7px;\n}\n\`\n`
    writeFileSync(path.join(app, 'src', 'styles.css'), originalStyles)
    writeFileSync(path.join(app, 'src', 'lib', 'pluginShellCss.ts'), originalPluginShell)

    const status = computeRoscoUiSyncStatus({
      workspaceRoot: ws,
      appRoot: app,
      previewCss: '',
    })
    expect(status.baselineRoot).toBe(base)
    expect(status.tokenDiffs.length).toBe(2)
    expect(status.artboardDiffs.length).toBe(1)
    expect(status.artboardDiffs[0]?.targetComponents).toContain('src/components/ui/button.tsx')

    const syncRes = await syncCanvasToRoscoApp({ workspaceRoot: ws, appRoot: app })
    expect(syncRes.ok).toBe(true)
    expect(syncRes.updatedTokens.length).toBe(2)
    expect(syncRes.updatedFiles).toEqual(['src/styles.css', 'src/lib/pluginShellCss.ts'])
    expect(syncRes.briefPath).toBe(path.join(ws, '.canvas', 'component-sync-brief.md'))
    expect(readFileSync(path.join(app, 'src', 'styles.css'), 'utf8')).toContain('--brand: #6d28d9;')
    expect(readFileSync(path.join(app, 'src', 'lib', 'pluginShellCss.ts'), 'utf8')).toContain('--brand: #6d28d9;')

    const shellCheck = applyTokenDiffsToPluginShellCss(
      readFileSync(path.join(app, 'src', 'lib', 'pluginShellCss.ts'), 'utf8'),
      new Map([['--color-brand', '#6d28d9']]),
    )
    expect(shellCheck.changed).toBe(false)

    const revertRes = await revertLastRoscoUiSync(app)
    expect(revertRes.ok).toBe(true)
    expect(readFileSync(path.join(app, 'src', 'styles.css'), 'utf8')).toBe(originalStyles)
    expect(readFileSync(path.join(app, 'src', 'lib', 'pluginShellCss.ts'), 'utf8')).toBe(originalPluginShell)
  })

  it('reads manual non-default theme overrides, ignores theme attr in artboard diffs, and renders data-rosco-theme', () => {
    const root = makeTempDir('rosco-ui-theme-manual-')
    const ws = path.join(root, 'rosco-ui')
    const base = path.join(root, 'rosco-original')
    const app = path.join(root, 'semantic-canvas')

    mkdirSync(path.join(ws, 'design-system', 'artifacts'), { recursive: true })
    mkdirSync(path.join(base, 'design-system', 'artifacts'), { recursive: true })
    mkdirSync(path.join(app, 'src'), { recursive: true })

    const tokensCss = `:root {\n  --color-surface: #ffffff;\n}\n\n[data-theme='v1'] {\n  --color-surface: #d2cbcb;\n}\n`
    writeFileSync(path.join(ws, 'design-system', 'tokens.css'), tokensCss)
    writeFileSync(
      path.join(base, 'design-system', 'artifacts', '01-foundations.html'),
      '<!doctype html>\n<html lang="en"><body><div>same</div></body></html>\n',
    )
    writeFileSync(
      path.join(ws, 'design-system', 'artifacts', '01-foundations.html'),
      '<!doctype html>\n<html lang="en" data-rosco-theme="v1"><body><div>same</div></body></html>\n',
    )
    writeFileSync(path.join(app, 'src', 'styles.css'), `:root {\n  --surface: #ffffff;\n}\n`)

    const status = computeRoscoUiSyncStatus({
      workspaceRoot: ws,
      appRoot: app,
      previewCss: buildLivePreviewCss(new Map([['--color-surface', '#d2cbcb']]), 'v1'),
      theme: 'v1',
    })
    expect(status.theme).toBe('v1')
    expect(status.availableThemes).toEqual(['default', 'v1'])
    expect(status.tokenDiffs.map((d) => [d.appVar, d.canvasValue])).toEqual([['--surface', '#d2cbcb']])
    expect(status.artboardDiffs).toEqual([])

    const rendered = renderPreviewDocument({
      frameId: '01-foundations',
      html: '<!doctype html><html lang="en" data-rosco-theme="v1"><head></head><body></body></html>',
      tokensCss,
      components: {},
    })
    expect(rendered).toContain("[data-theme='v1'], [data-rosco-theme='v1']")
  })
})
