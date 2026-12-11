import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

interface CliOptions {
  dryRun: boolean
  pull: boolean
  remote: string | undefined
  outDir: string
  help: boolean
}

interface GitMetadata {
  commit: string
  branch: string
  generatedAt: string
}

interface BundleFileSpec {
  filename: string
  title: string
  sources: string[]
  buildBody: () => string
}

interface GeneratedFileInfo {
  filename: string
  bytes: number
}

interface ExportedContractSymbol {
  kind: 'interface' | 'type' | 'const'
  name: string
  summary: string
}

interface RegisteredToolInfo {
  name: string
  description: string
  source: string
}

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..')
const DEFAULT_OUT_DIR = path.join(REPO_ROOT, '.notebook-bundle')

const SETUP_GUIDE = [
  '3-step rclone & Project Brain sync setup:',
  '  1. Install rclone (`brew install rclone` or `https://rclone.org/install.sh`)',
  '  2. Run `rclone config` once to create your remote (e.g., `heyo` WebDAV or `gdrive`)',
  '  3. Set `ROSCO_NOTEBOOK_REMOTE="heyo:Rosco-Project-Brain"` in `.env` and run `bun run notebook:sync`.',
].join('\n')

function printHelp(): void {
  const usage = [
    'Usage: bun scripts/sync-notebook.ts [options]',
    '',
    'Options:',
    '  --pull                    Pull new proposals (.md) from <remote>/inbox into docs/research/',
    '  --dry-run, --local-only   Build .notebook-bundle/ (or list inbox files with --pull) without writing remotely/locally',
    '  --remote <remote:path>    Override ROSCO_NOTEBOOK_REMOTE (e.g. heyo:Rosco-Project-Brain)',
    '  --out <dir>               Override output directory (default: <repoRoot>/.notebook-bundle)',
    '  -h, --help                Show this help message and setup guide',
    '',
    SETUP_GUIDE,
  ].join('\n')
  console.log(usage)
}

function parseArgs(argv: readonly string[]): CliOptions {
  let dryRun = false
  let pull = false
  let remote = process.env.ROSCO_NOTEBOOK_REMOTE?.trim() || undefined
  let outDir = DEFAULT_OUT_DIR
  let help = false

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (!arg) continue

    if (arg === '--dry-run' || arg === '--local-only') {
      dryRun = true
    } else if (arg === '--pull') {
      pull = true
    } else if (arg === '--help' || arg === '-h') {
      help = true
    } else if (arg === '--remote') {
      const next = argv[i + 1]
      if (!next || next.startsWith('-')) {
        throw new Error('Missing value for --remote')
      }
      remote = next.trim()
      i += 1
    } else if (arg.startsWith('--remote=')) {
      const value = arg.slice('--remote='.length).trim()
      if (!value) {
        throw new Error('Missing value for --remote=')
      }
      remote = value
    } else if (arg === '--out') {
      const next = argv[i + 1]
      if (!next || next.startsWith('-')) {
        throw new Error('Missing value for --out')
      }
      outDir = path.resolve(REPO_ROOT, next)
      i += 1
    } else if (arg.startsWith('--out=')) {
      const value = arg.slice('--out='.length).trim()
      if (!value) {
        throw new Error('Missing value for --out=')
      }
      outDir = path.resolve(REPO_ROOT, value)
    } else {
      throw new Error(`Unknown argument: ${arg}`)
    }
  }

  return { dryRun, pull, remote, outDir, help }
}

function runGit(args: readonly string[]): string {
  const result = spawnSync('git', args, {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  })
  if (result.status !== 0) return 'unknown'
  const trimmed = result.stdout.trim()
  return trimmed || 'unknown'
}

function getGitMetadata(): GitMetadata {
  return {
    commit: runGit(['rev-parse', '--short', 'HEAD']),
    branch: runGit(['rev-parse', '--abbrev-ref', 'HEAD']),
    generatedAt: new Date().toISOString(),
  }
}

function readRepoFile(relPath: string): string {
  const fullPath = path.join(REPO_ROOT, relPath)
  if (!existsSync(fullPath)) {
    return `_Missing file: \`${relPath}\`_`
  }
  return readFileSync(fullPath, 'utf8').trimEnd()
}

function readExcerpt(relPath: string, maxLines: number): string {
  const fullPath = path.join(REPO_ROOT, relPath)
  if (!existsSync(fullPath)) {
    return `_Missing file: \`${relPath}\`_`
  }
  const lines = readFileSync(fullPath, 'utf8').split(/\r?\n/)
  const slice = lines.slice(0, maxLines).join('\n').trimEnd()
  if (lines.length <= maxLines) return slice
  return `${slice}\n\n_...truncated at ${maxLines} of ${lines.length} lines (see \`${relPath}\` for full report)._`
}

function listSortedMarkdownFiles(relDir: string, excludeNames: readonly string[] = []): string[] {
  const fullDir = path.join(REPO_ROOT, relDir)
  if (!existsSync(fullDir)) return []
  return readdirSync(fullDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.md') && !excludeNames.includes(entry.name))
    .map((entry) => path.posix.join(relDir, entry.name))
    .sort((a, b) => a.localeCompare(b))
}

function formatSection(heading: string, sourcePath: string, content: string): string {
  return [`## ${heading}`, '', `> Source: \`${sourcePath}\``, '', content].join('\n')
}

function buildHeader(title: string, meta: GitMetadata, sources: readonly string[]): string {
  return [
    `# ${title}`,
    '',
    `- **Generated:** ${meta.generatedAt}`,
    `- **Git Commit:** \`${meta.commit}\``,
    `- **Branch:** \`${meta.branch}\``,
    `- **Source of Truth:** ${sources.map((s) => `\`${s}\``).join(', ')}`,
    '',
    '---',
  ].join('\n')
}

function extractLocalContractExports(relPath: string): ExportedContractSymbol[] {
  const content = readRepoFile(relPath)
  const lines = content.split(/\r?\n/)
  const symbols: ExportedContractSymbol[] = []

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    if (!line) continue
    const match = /^export\s+(interface|type|const)\s+([A-Za-z0-9_]+)(.*)$/.exec(line)
    if (!match) continue

    const kind = match[1] as ExportedContractSymbol['kind']
    const name = match[2] ?? ''
    const rest = (match[3] ?? '').trim()

    let summary = ''
    if (kind === 'interface') {
      const fields: string[] = []
      let depth = (line.match(/\{/g)?.length ?? 0) - (line.match(/\}/g)?.length ?? 0)
      for (let j = i + 1; j < lines.length && depth > 0; j += 1) {
        const rawLine = lines[j] ?? ''
        if (depth === 1) {
          const fieldMatch = /^\s+([A-Za-z0-9_]+\??):/.exec(rawLine)
          if (fieldMatch?.[1]) {
            fields.push(fieldMatch[1])
          }
        }
        depth += (rawLine.match(/\{/g)?.length ?? 0) - (rawLine.match(/\}/g)?.length ?? 0)
      }
      summary = fields.length > 0 ? `fields: ${fields.join(', ')}` : 'interface'
    } else if (kind === 'type') {
      summary = rest.replace(/^=\s*/, '').replace(/\s+/g, ' ')
    } else {
      summary = 'exported constant'
    }

    symbols.push({ kind, name, summary })
  }

  return symbols
}

function buildContractsSummary(): string {
  const symbols = extractLocalContractExports('packages/local-contracts/src/index.ts')
  const rows = symbols.map((sym) => `| \`${sym.name}\` | \`${sym.kind}\` | ${sym.summary.replaceAll('|', '\\|')} |`)
  return [
    '## Exported Contracts (`packages/local-contracts/src/index.ts`)',
    '',
    '> Source: `packages/local-contracts/src/index.ts`',
    '',
    '| Symbol | Kind | Summary |',
    '| --- | --- | --- |',
    ...rows,
  ].join('\n')
}

function buildPackageScriptsTable(): string {
  const raw = readRepoFile('package.json')
  const parsed = JSON.parse(raw) as { scripts?: Record<string, string> }
  const scripts = parsed.scripts ?? {}
  const rows = Object.entries(scripts).map(([name, cmd]) => `| \`${name}\` | \`${cmd.replaceAll('|', '\\|')}\` |`)
  return ['## `package.json` Scripts', '', '| Script | Command |', '| --- | --- |', ...rows].join('\n')
}

function listDirectoryEntries(relDir: string): string[] {
  const fullDir = path.join(REPO_ROOT, relDir)
  if (!existsSync(fullDir)) return []
  return readdirSync(fullDir, { withFileTypes: true })
    .map((entry) => (entry.isDirectory() ? `${entry.name}/` : entry.name))
    .sort((a, b) => a.localeCompare(b))
}

function buildDirectoryOverview(): string {
  const dirs = ['src/components/', 'src/lib/', 'server/', 'packages/', '.canvas/plugins/', '.agents/skills/']
  const sections = dirs.map((dir) => {
    const cleanDir = dir.replace(/\/$/, '')
    const entries = listDirectoryEntries(cleanDir)
    const preview =
      entries.length > 0 ? entries.map((entry) => `\`${entry}\``).join(', ') : '_Directory not found or empty_'
    return `- **\`${dir}\`** (${entries.length} entries): ${preview}`
  })

  return ['## Directory Overview', '', ...sections].join('\n')
}

function parseToolsFromFile(relPath: string, registryName: string): RegisteredToolInfo[] {
  const content = readRepoFile(relPath)
  const startIdx = content.indexOf(`export const ${registryName}`)
  if (startIdx === -1) return []

  const section = content.slice(startIdx)
  const tools: RegisteredToolInfo[] = []
  const entryRegex = /^\s{2}([a-z0-9_]+):\s*\{[\s\S]*?description:\s*(?:\n\s*)?(['"`])([\s\S]*?)\2/gm

  for (const match of section.matchAll(entryRegex)) {
    const name = match[1]
    const rawDesc = match[3]
    if (!name || !rawDesc) continue
    const description = rawDesc.replace(/\s+/g, ' ').trim()
    tools.push({ name, description, source: relPath })
  }

  return tools
}

function buildMcpToolsSection(): string {
  const toolsPath = 'packages/local-mcp/src/tools.ts'
  const toolsContent = readRepoFile(toolsPath)
  const mainTools = parseToolsFromFile(toolsPath, 'TOOL_REGISTRY')
  const pluginTools = toolsContent.includes('...PLUGIN_TOOL_REGISTRY')
    ? parseToolsFromFile('packages/local-mcp/src/tools/plugins.ts', 'PLUGIN_TOOL_REGISTRY')
    : []

  const allTools = [...mainTools, ...pluginTools]
  const rows = allTools.map(
    (tool, index) =>
      `| ${index + 1} | \`${tool.name}\` | \`${tool.source}\` | ${tool.description.replaceAll('|', '\\|')} |`,
  )

  return [
    `## Registered Local MCP Tools (${allTools.length} total)`,
    '',
    '> Parsed from `packages/local-mcp/src/tools.ts` (including spread `PLUGIN_TOOL_REGISTRY`).',
    '',
    '| # | Tool Name | Source | Description |',
    '| --: | --- | --- | --- |',
    ...rows,
  ].join('\n')
}

function createBundleSpecs(): BundleFileSpec[] {
  const ruleFiles = listSortedMarkdownFiles('.agents/rules')
  const planFiles = listSortedMarkdownFiles('docs/plans', ['README.md'])
  const researchFiles = listSortedMarkdownFiles('docs/research', ['README.md'])
  const extraTopLevelDocs = listSortedMarkdownFiles('docs', [
    'INDEX.md',
    'ARCHITECTURE.md',
    'ROADMAP.md',
    'rebrand-rosco.md',
    'phase-8-red-team-report.md',
    'phase-9-audit-report.md',
  ])

  return [
    {
      filename: '01-constitution-and-rules.md',
      title: 'Rosco Semantic Canvas — Constitution & Rules',
      sources: ['AGENTS.md', ...ruleFiles, 'design-system/DESIGN.md'],
      buildBody: () => {
        const parts = [
          formatSection('Constitution (`AGENTS.md`)', 'AGENTS.md', readRepoFile('AGENTS.md')),
          ...ruleFiles.map((file) => formatSection(`Rule: \`${path.basename(file)}\``, file, readRepoFile(file))),
          formatSection(
            'Design System (`design-system/DESIGN.md`)',
            'design-system/DESIGN.md',
            readRepoFile('design-system/DESIGN.md'),
          ),
        ]
        return parts.join('\n\n---\n\n')
      },
    },
    {
      filename: '02-architecture-and-contracts.md',
      title: 'Rosco Semantic Canvas — Architecture & Contracts',
      sources: ['docs/ARCHITECTURE.md', '.canvas/plugin-contract.d.ts', 'packages/local-contracts/src/index.ts'],
      buildBody: () => {
        const pluginContract = readRepoFile('.canvas/plugin-contract.d.ts')
        const parts = [
          formatSection(
            'Architecture (`docs/ARCHITECTURE.md`)',
            'docs/ARCHITECTURE.md',
            readRepoFile('docs/ARCHITECTURE.md'),
          ),
          formatSection(
            'Plugin Contract (`.canvas/plugin-contract.d.ts`)',
            '.canvas/plugin-contract.d.ts',
            `\`\`\`ts\n${pluginContract}\n\`\`\``,
          ),
          buildContractsSummary(),
        ]
        return parts.join('\n\n---\n\n')
      },
    },
    {
      filename: '03-roadmap-and-active-plans.md',
      title: 'Rosco Semantic Canvas — Roadmap & Active Plans',
      sources: ['docs/ROADMAP.md', ...planFiles],
      buildBody: () => {
        const parts = [
          formatSection('Roadmap (`docs/ROADMAP.md`)', 'docs/ROADMAP.md', readRepoFile('docs/ROADMAP.md')),
          ...planFiles.map((file) => formatSection(`Plan: \`${path.basename(file)}\``, file, readRepoFile(file))),
        ]
        return parts.join('\n\n---\n\n')
      },
    },
    {
      filename: '04-audits-and-research.md',
      title: 'Rosco Semantic Canvas — Audits & Research',
      sources: [
        'docs/research/README.md',
        'docs/rebrand-rosco.md',
        ...researchFiles,
        ...extraTopLevelDocs,
        'docs/phase-8-red-team-report.md',
        'docs/phase-9-audit-report.md',
      ],
      buildBody: () => {
        const parts = [
          formatSection(
            'NotebookLM Inbox Protocol & Research Template (`docs/research/README.md`)',
            'docs/research/README.md',
            readRepoFile('docs/research/README.md'),
          ),
          formatSection(
            'Rebrand Notes (`docs/rebrand-rosco.md`)',
            'docs/rebrand-rosco.md',
            readRepoFile('docs/rebrand-rosco.md'),
          ),
          ...researchFiles.map((file) =>
            formatSection(`Research: \`${path.basename(file)}\``, file, readRepoFile(file)),
          ),
          ...extraTopLevelDocs.map((file) =>
            formatSection(`Doc: \`${path.basename(file)}\``, file, readRepoFile(file)),
          ),
          formatSection(
            'Phase 8 Red-Team Report (Executive Excerpt)',
            'docs/phase-8-red-team-report.md',
            readExcerpt('docs/phase-8-red-team-report.md', 60),
          ),
          formatSection(
            'Phase 9 Audit Report (Executive Excerpt)',
            'docs/phase-9-audit-report.md',
            readExcerpt('docs/phase-9-audit-report.md', 60),
          ),
        ]
        return parts.join('\n\n---\n\n')
      },
    },
    {
      filename: '05-repo-map.md',
      title: 'Rosco Semantic Canvas — Repository Map',
      sources: ['package.json', 'packages/local-mcp/src/tools.ts', 'packages/local-mcp/src/tools/plugins.ts'],
      buildBody: () => {
        return [buildPackageScriptsTable(), buildDirectoryOverview(), buildMcpToolsSection()].join('\n\n---\n\n')
      },
    },
  ]
}

function formatSize(bytes: number): string {
  const kb = (bytes / 1024).toFixed(1)
  return `${bytes} B (${kb} KB)`
}

function writeBundle(outDir: string, meta: GitMetadata): GeneratedFileInfo[] {
  mkdirSync(outDir, { recursive: true })
  const specs = createBundleSpecs()
  const generated: GeneratedFileInfo[] = []

  for (const spec of specs) {
    const header = buildHeader(spec.title, meta, spec.sources)
    const body = spec.buildBody()
    const content = `${header}\n\n${body}\n`
    const targetPath = path.join(outDir, spec.filename)
    writeFileSync(targetPath, content, 'utf8')
    const stats = statSync(targetPath)
    generated.push({ filename: spec.filename, bytes: stats.size })
  }

  return generated
}

function printSummary(outDir: string, files: readonly GeneratedFileInfo[]): void {
  const totalBytes = files.reduce((sum, file) => sum + file.bytes, 0)
  console.log(`Notebook bundle written to ${path.relative(REPO_ROOT, outDir) || '.'}:`)
  for (const file of files) {
    console.log(`  - ${file.filename}: ${formatSize(file.bytes)}`)
  }
  console.log(`  Total: ${formatSize(totalBytes)} across ${files.length} files`)
}

function hasRclone(): boolean {
  const check = spawnSync('rclone', ['version'], { stdio: 'ignore' })
  return !check.error && check.status === 0
}

function isGoogleDriveRemote(remote: string): boolean {
  const colonIdx = remote.indexOf(':')
  if (colonIdx <= 0) return false
  const remotePrefix = remote.slice(0, colonIdx + 1)
  const list = spawnSync('rclone', ['listremotes', '--long'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  })
  if (list.error || list.status !== 0) return false
  for (const line of list.stdout.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed) continue
    const [name, type] = trimmed.split(/\s+/)
    if (name === remotePrefix) {
      return type === 'drive'
    }
  }
  return false
}

function isMissingRemoteDirError(stderr: string | undefined): boolean {
  if (!stderr) return false
  return /directory not found|404 not found|object not found|doesn't exist/i.test(stderr)
}

function uploadWithRclone(outDir: string, remote: string | undefined, dryRun: boolean): number {
  if (dryRun) {
    console.log('Dry run enabled; skipping remote upload.')
    return 0
  }

  if (!hasRclone() || !remote) {
    const reason = !hasRclone() ? 'rclone is not installed' : 'ROSCO_NOTEBOOK_REMOTE / --remote is not configured'
    console.log(`\nSkipping remote upload (${reason}).\n${SETUP_GUIDE}`)
    return 0
  }

  console.log(`\nSyncing bundle to ${remote} via rclone...`)
  const upload = spawnSync('rclone', ['copy', outDir, remote], { stdio: 'inherit' })

  if (upload.error || upload.status !== 0) {
    console.error(`rclone failed with exit code ${upload.status ?? 1}.`)
    return upload.status ?? 1
  }

  console.log('Remote sync complete.')
  return 0
}

function slugifyMarkdownFilename(rawName: string): string {
  const base = rawName.replace(/\.md$/i, '')
  const slug = base
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return `${slug || 'proposal'}.md`
}

function pullFromInbox(remote: string | undefined, dryRun: boolean): number {
  if (!hasRclone() || !remote) {
    const reason = !hasRclone() ? 'rclone is not installed' : 'ROSCO_NOTEBOOK_REMOTE / --remote is not configured'
    console.log(`Skipping inbox pull (${reason}).\n${SETUP_GUIDE}`)
    return 0
  }

  const inboxRemote = `${remote.replace(/\/+$/, '')}/inbox`
  const researchDir = path.join(REPO_ROOT, 'docs', 'research')
  const driveExportArgs = isGoogleDriveRemote(remote) ? ['--drive-export-formats', 'md'] : []
  mkdirSync(researchDir, { recursive: true })

  if (dryRun) {
    console.log(`Checking inbox at ${inboxRemote} (dry run)...`)
    const list = spawnSync(
      'rclone',
      ['lsf', inboxRemote, '--max-depth', '1', '--files-only', ...driveExportArgs, '--include', '*.md'],
      {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    )
    if (list.error || list.status !== 0) {
      const stderr = list.stderr?.trim()
      if (isMissingRemoteDirError(stderr)) {
        console.log(`Inbox folder not found yet at ${inboxRemote}. Create it with: rclone mkdir "${inboxRemote}"`)
        return 0
      }
      console.error(stderr || `rclone lsf failed with exit code ${list.status ?? 1}.`)
      return list.status ?? 1
    }

    const entries = list.stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.endsWith('.md') && line.toLowerCase() !== 'readme.md')

    if (entries.length === 0) {
      console.log(`No proposals found in ${inboxRemote}.`)
      return 0
    }

    console.log(`Found ${entries.length} inbox file(s):`)
    for (const entry of entries) {
      console.log(`  - ${entry} -> docs/research/${slugifyMarkdownFilename(entry)}`)
    }
    return 0
  }

  const stageDir = mkdtempSync(path.join(tmpdir(), 'rosco-notebook-inbox-'))
  try {
    console.log(`Pulling proposals from ${inboxRemote} into docs/research/...`)
    const pull = spawnSync(
      'rclone',
      ['copy', inboxRemote, stageDir, '--max-depth', '1', ...driveExportArgs, '--include', '*.md'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
    )

    if (pull.error || pull.status !== 0) {
      const stderr = pull.stderr?.trim()
      if (isMissingRemoteDirError(stderr)) {
        console.log(`Inbox folder not found yet at ${inboxRemote}. Create it with: rclone mkdir "${inboxRemote}"`)
        return 0
      }
      console.error(stderr || `rclone copy failed with exit code ${pull.status ?? 1}.`)
      return pull.status ?? 1
    }

    const pulled = readdirSync(stageDir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.md'))
      .map((entry) => entry.name)
      .filter((name) => name.toLowerCase() !== 'readme.md')
      .sort((a, b) => a.localeCompare(b))

    if (pulled.length === 0) {
      console.log(`No new proposals found in ${inboxRemote}.`)
      return 0
    }

    const added: string[] = []
    const updated: string[] = []
    const unchanged: string[] = []
    const toArchive: string[] = []

    for (const rawName of pulled) {
      const targetName = slugifyMarkdownFilename(rawName)
      const targetPath = path.join(researchDir, targetName)
      const incoming = `${readFileSync(path.join(stageDir, rawName), 'utf8').replace(/\r\n/g, '\n').trimEnd()}\n`
      const relTarget = `docs/research/${targetName}`

      if (!existsSync(targetPath)) {
        writeFileSync(targetPath, incoming, 'utf8')
        added.push(relTarget)
      } else {
        const existing = readFileSync(targetPath, 'utf8')
        if (existing === incoming) {
          unchanged.push(relTarget)
        } else {
          writeFileSync(targetPath, incoming, 'utf8')
          updated.push(relTarget)
        }
      }
      toArchive.push(rawName)
    }

    const processedRemote = `${inboxRemote}/processed`
    const archived: string[] = []
    const archiveFailed: string[] = []

    if (toArchive.length > 0) {
      const mkdirResult = spawnSync('rclone', ['mkdir', processedRemote], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      if (mkdirResult.error || mkdirResult.status !== 0) {
        const stderr = mkdirResult.stderr?.trim()
        console.warn(`Warning: could not create ${processedRemote} (${stderr || `exit ${mkdirResult.status ?? 1}`}).`)
      } else {
        for (const rawName of toArchive) {
          const move = spawnSync('rclone', ['moveto', `${inboxRemote}/${rawName}`, `${processedRemote}/${rawName}`], {
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
          })
          if (move.error || move.status !== 0) {
            const stderr = move.stderr?.trim()
            archiveFailed.push(`${rawName} (${stderr || `exit ${move.status ?? 1}`})`)
          } else {
            archived.push(rawName)
          }
        }
      }
    }

    if (added.length > 0) console.log(`  NEW (${added.length}): ${added.join(', ')}`)
    if (updated.length > 0) console.log(`  UPDATED (${updated.length}): ${updated.join(', ')}`)
    if (unchanged.length > 0) console.log(`  UNCHANGED (${unchanged.length}): ${unchanged.join(', ')}`)
    if (archived.length > 0)
      console.log(`  ARCHIVED (${archived.length}): ${archived.join(', ')} -> ${processedRemote}/`)
    if (archiveFailed.length > 0) {
      console.warn(`  ARCHIVE FAILED (${archiveFailed.length}): ${archiveFailed.join(', ')}`)
    }
    if (added.length > 0 || updated.length > 0) {
      console.log('Next: review the pulled file(s), link new docs in docs/INDEX.md, and run `bun run doc-lint`.')
    }
    return 0
  } finally {
    rmSync(stageDir, { recursive: true, force: true })
  }
}

function main(): void {
  const options = parseArgs(process.argv.slice(2))
  if (options.help) {
    printHelp()
    return
  }

  if (options.pull) {
    const exitCode = pullFromInbox(options.remote, options.dryRun)
    if (exitCode !== 0) {
      process.exitCode = exitCode
    }
    return
  }

  const meta = getGitMetadata()
  const files = writeBundle(options.outDir, meta)
  printSummary(options.outDir, files)

  const exitCode = uploadWithRclone(options.outDir, options.remote, options.dryRun)
  if (exitCode !== 0) {
    process.exitCode = exitCode
  }
}

main()
