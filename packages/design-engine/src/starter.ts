import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { WorkspaceReadiness } from '../../../shared/types.ts'
import { STARTER_PLUGIN_CONTRACT_DTS, STARTER_PLUGIN_FILES, STARTER_PLUGINS_CONFIG_JSON } from './starterPlugins.ts'
import { artifactBaseName } from './sync.ts'

export const STARTER_TOKENS_CSS = `:root {
  /* Surfaces & ink */
  --color-bg: #f8fafc;
  --color-surface: #ffffff;
  --color-surface-elevated: #f1f5f9;
  --color-border: #cbd5e1;
  --color-text: #0f172a;
  --color-text-muted: #475569;

  /* Brand & semantic */
  --color-primary: #2563eb;
  --color-primary-ink: #ffffff;
  --color-accent: #0284c7;
  --color-danger: #dc2626;

  /* Spacing scale */
  --space-1: 0.25rem;
  --space-2: 0.5rem;
  --space-3: 0.75rem;
  --space-4: 1rem;
  --space-6: 1.5rem;
  --space-8: 2rem;

  /* Radii & shadows */
  --radius-sm: 0.25rem;
  --radius-md: 0.5rem;
  --radius-lg: 0.75rem;
  --shadow-sm: 0 1px 2px rgb(15 23 42 / 0.06);
  --shadow-md: 0 4px 12px rgb(15 23 42 / 0.1);

  /* Typography */
  --font-sans: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
  --font-mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
}

[data-theme='dark'] {
  --color-bg: #0b1120;
  --color-surface: #111827;
  --color-surface-elevated: #1e293b;
  --color-border: #334155;
  --color-text: #f8fafc;
  --color-text-muted: #94a3b8;
  --color-primary: #60a5fa;
  --color-primary-ink: #0b1120;
  --color-accent: #38bdf8;
  --color-danger: #f87171;
}
`

export const STARTER_DESIGN_MD = `# Design System Rules

These rules govern all design artifacts and components in \`design-system/\`.

## 1. Pure HTML5 & CSS Custom Properties Only

- Author standalone HTML5 documents in \`design-system/artifacts/\`.
- Style using CSS custom properties (\`var(--token)\`) declared in \`design-system/tokens.css\`.
- Never use template compilers, \`{{...}}\` mustache syntax, \`data-bind\`, \`data-loop\`, or Shadow DOM (\`shadowrootmode\`).

## 2. Keyed Data & Flat Components

- Store shared data in sibling keyed YAML files (\`<name>.data.yaml\`) bound only to leaf elements with \`data-field="dot.path"\`.
- Author reusable components in \`design-system/components/<tag-name>.html\` using flat \`@scope\` CSS and native \`<slot>\`.
`

export const STARTER_CARD_COMPONENT = `<style>
  @scope (.ds-card) {
    :scope {
      display: flex;
      flex-direction: column;
      gap: var(--space-4);
      padding: var(--space-6);
      background-color: var(--color-surface);
      color: var(--color-text);
      border: 1px solid var(--color-border);
      border-radius: var(--radius-md);
      box-shadow: var(--shadow-sm);
      font-family: var(--font-sans);
    }

    .ds-card__header {
      display: flex;
      flex-direction: column;
      gap: var(--space-1);
    }

    .ds-card__body {
      display: flex;
      flex-direction: column;
      gap: var(--space-3);
    }
  }
</style>
<article class="ds-card">
  <header class="ds-card__header">
    <slot name="header"></slot>
  </header>
  <div class="ds-card__body">
    <slot></slot>
  </div>
</article>
`

export const STARTER_ARTIFACT_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Starter — Semantic Canvas</title>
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

      .starter-shell {
        width: min(100%, 42rem);
      }

      .starter-title {
        margin: 0;
        color: var(--color-text);
      }

      .starter-copy {
        margin: 0;
        color: var(--color-text-muted);
      }

      .starter-badge {
        display: inline-block;
        align-self: flex-start;
        padding: var(--space-1) var(--space-3);
        border-radius: var(--radius-sm);
        background-color: var(--color-primary);
        color: var(--color-primary-ink);
        font-family: var(--font-mono);
      }
    </style>
  </head>
  <body>
    <main class="starter-shell">
      <ds-card>
        <h1 slot="header" class="starter-title">Semantic Canvas Workspace</h1>
        <span class="starter-badge">HTML5 + CSS Tokens</span>
        <p class="starter-copy">
          Edit files directly in design-system/ or iterate with an MCP-connected agent. Every change syncs live.
        </p>
      </ds-card>
    </main>
  </body>
</html>
`

/** Inspect a workspace directory to see whether starter tokens, rules, and artifacts exist. */
export function inspectWorkspaceReadiness(workspaceRoot: string): WorkspaceReadiness {
  const resolved = path.resolve(workspaceRoot)
  const designDir = path.join(resolved, 'design-system')
  const artifactsDir = path.join(designDir, 'artifacts')
  const hasDesignDir = existsSync(designDir)
  const hasTokensCss = existsSync(path.join(designDir, 'tokens.css'))
  const hasDesignMd = existsSync(path.join(designDir, 'DESIGN.md'))

  let artifactCount = 0
  if (existsSync(artifactsDir)) {
    for (const entry of readdirSync(artifactsDir, { withFileTypes: true })) {
      if (entry.isFile() && artifactBaseName(entry.name) !== null) {
        artifactCount += 1
      }
    }
  }

  return {
    workspaceRoot: resolved,
    hasDesignDir,
    hasTokensCss,
    hasDesignMd,
    hasArtifacts: artifactCount > 0,
    artifactCount,
    needsInit: !hasTokensCss || artifactCount === 0,
  }
}

/** Scaffold missing starter files (`tokens.css`, `DESIGN.md`, `ds-card.html`, `starter.html`) idempotently. */
export function initializeStarterWorkspace(workspaceRoot: string): {
  createdFiles: string[]
  readiness: WorkspaceReadiness
} {
  const resolved = path.resolve(workspaceRoot)
  const designDir = path.join(resolved, 'design-system')
  const componentsDir = path.join(designDir, 'components')
  const artifactsDir = path.join(designDir, 'artifacts')
  const pluginsDir = path.join(resolved, '.canvas', 'plugins')

  mkdirSync(designDir, { recursive: true })
  mkdirSync(componentsDir, { recursive: true })
  mkdirSync(artifactsDir, { recursive: true })
  mkdirSync(pluginsDir, { recursive: true })

  const createdFiles: string[] = []
  const writeIfMissing = (filePath: string, content: string): void => {
    if (existsSync(filePath)) return
    writeFileSync(filePath, content, 'utf8')
    createdFiles.push(filePath)
  }

  writeIfMissing(path.join(designDir, 'tokens.css'), STARTER_TOKENS_CSS)
  writeIfMissing(path.join(designDir, 'DESIGN.md'), STARTER_DESIGN_MD)
  writeIfMissing(path.join(componentsDir, 'ds-card.html'), STARTER_CARD_COMPONENT)

  for (const pluginFile of STARTER_PLUGIN_FILES) {
    writeIfMissing(path.join(pluginsDir, pluginFile.filename), pluginFile.content)
  }
  const canvasConfigDir = path.dirname(pluginsDir)
  writeIfMissing(path.join(canvasConfigDir, 'plugin-contract.d.ts'), STARTER_PLUGIN_CONTRACT_DTS)
  writeIfMissing(path.join(canvasConfigDir, 'plugins.config.json'), STARTER_PLUGINS_CONFIG_JSON)

  const preCheck = inspectWorkspaceReadiness(resolved)
  if (preCheck.artifactCount === 0) {
    writeIfMissing(path.join(artifactsDir, 'starter.html'), STARTER_ARTIFACT_HTML)
  }

  return {
    createdFiles,
    readiness: inspectWorkspaceReadiness(resolved),
  }
}
