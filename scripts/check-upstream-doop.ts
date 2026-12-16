#!/usr/bin/env bun
/**
 * scripts/check-upstream-doop.ts
 *
 * Fetches upstream doop-design/doop releases and commits since the last audited
 * watermark in `.agents/skills/upstream-doop-audit/state.json`, groups new
 * commits by relevance area for Rosco, and outputs a structured audit digest.
 *
 * Usage:
 *   bun run upstream:check
 *   bun run upstream:check -- --since v0.19.0
 *   bun run upstream:check -- --no-fetch
 *   bun run upstream:check -- --json
 *   bun run upstream:mark -- --note "Ported Tier 1-2 items"
 */

import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const __filename = fileURLToPath(import.meta.url)
const ROOT = resolve(dirname(__filename), '..')
const STATE_PATH = join(ROOT, '.agents', 'skills', 'upstream-doop-audit', 'state.json')

interface AuditHistoryEntry {
  date: string
  range: string
  releases: string[]
  adoptedSummary: string
  deferredToBacklog?: string[]
}

interface AuditState {
  upstreamRepo: string
  upstreamRemote: string
  upstreamBranch: string
  forkBaselineSha: string
  forkBaselineTag: string
  lastAuditedSha: string
  lastAuditedRelease: string
  lastAuditedAt: string
  history: AuditHistoryEntry[]
}

interface GithubRelease {
  tag_name: string
  name: string | null
  published_at: string | null
  html_url: string
  body: string | null
}

type CommitBucket = 'canvas-editor' | 'frame-runtime' | 'desktop-tauri' | 'mcp-server-cli' | 'skip-candidate' | 'other'

interface CommitSummary {
  sha: string
  shortSha: string
  date: string
  subject: string
  files: string[]
  bucket: CommitBucket
}

function readState(): AuditState {
  if (!existsSync(STATE_PATH)) {
    throw new Error(`Missing audit state file at ${STATE_PATH}`)
  }
  return JSON.parse(readFileSync(STATE_PATH, 'utf8')) as AuditState
}

function runGit(args: string[]): string {
  return execFileSync('git', args, {
    cwd: ROOT,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
}

function tryRunGit(args: string[]): { ok: boolean; stdout: string; stderr: string } {
  try {
    const stdout = runGit(args)
    return { ok: true, stdout, stderr: '' }
  } catch (error: unknown) {
    const err = error as { stdout?: Buffer | string; stderr?: Buffer | string; message?: string }
    return {
      ok: false,
      stdout: typeof err.stdout === 'string' ? err.stdout : (err.stdout?.toString('utf8') ?? ''),
      stderr: typeof err.stderr === 'string' ? err.stderr : (err.stderr?.toString('utf8') ?? err.message ?? ''),
    }
  }
}

function parseArgValue(argv: string[], flag: string): string | undefined {
  const idx = argv.indexOf(flag)
  if (idx === -1) return undefined
  return argv[idx + 1]
}

async function fetchGithubReleases(repo: string): Promise<{ releases: GithubRelease[]; warning?: string }> {
  try {
    const res = await fetch(`https://api.github.com/repos/${repo}/releases?per_page=20`, {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'rosco-upstream-audit',
      },
    })
    if (!res.ok) {
      return { releases: [], warning: `GitHub releases API returned HTTP ${res.status}` }
    }
    const data = (await res.json()) as unknown
    if (!Array.isArray(data)) {
      return { releases: [], warning: 'Unexpected GitHub releases API payload' }
    }
    return { releases: data as GithubRelease[] }
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error)
    return { releases: [], warning: `Could not fetch GitHub releases (${message})` }
  }
}

function classifyCommit(subject: string, files: string[]): CommitBucket {
  const lower = subject.toLowerCase()
  const allSkipFiles =
    files.length > 0 &&
    files.every(
      (f) =>
        f.startsWith('ios/') ||
        f.startsWith('server/db/') ||
        f.startsWith('server/auth') ||
        f.startsWith('src/pages/Admin') ||
        f.startsWith('src/pages/Home') ||
        f.startsWith('src/pages/Community') ||
        f.startsWith('.github/'),
    )

  if (
    allSkipFiles ||
    /^(?:feat|fix|chore|perf|ci)\((?:ios|mobile|auth|admin|analytics|db|access|folders|workspaces|share|billing|live-activities|deps)\):/i.test(
      lower,
    ) ||
    /\b(?:pglite|postgres|posthog|app review|apns|blitzkit)\b/i.test(lower)
  ) {
    return 'skip-candidate'
  }

  if (files.some((f) => f.startsWith('src/frame-runtime/')) || /\bframe-runtime\b/i.test(lower)) {
    return 'frame-runtime'
  }

  if (
    files.some((f) => f.startsWith('desktop/') || f.startsWith('src-tauri/')) ||
    /^(?:feat|fix|perf)\(desktop\):/i.test(lower)
  ) {
    return 'desktop-tauri'
  }

  if (
    files.some(
      (f) =>
        f.startsWith('src/components/') ||
        f.startsWith('src/pages/CanvasPage') ||
        f.startsWith('src/lib/') ||
        f === 'src/styles.css' ||
        f === 'index.html',
    ) ||
    /^(?:feat|fix|perf)\((?:canvas|editor|frames|layers|pages|inspector|ui|prototype|components|web)\):/i.test(lower)
  ) {
    return 'canvas-editor'
  }

  if (
    files.some((f) => f.startsWith('server/') || f.startsWith('cli/') || f.startsWith('packages/')) ||
    /^(?:feat|fix|perf)\((?:server|mcp|cli|screenshots|agent|agents|renderer)\):/i.test(lower)
  ) {
    return 'mcp-server-cli'
  }

  return 'other'
}

function collectCommits(baseRef: string, headRef: string): CommitSummary[] {
  const raw = runGit(['log', '--reverse', '--format=%H%x1f%ad%x1f%s', '--date=short', `${baseRef}..${headRef}`])
  if (!raw) return []

  const commits: CommitSummary[] = []
  for (const line of raw.split('\n')) {
    const [sha, date, subject] = line.split('\x1f')
    if (!sha || !subject) continue
    const filesRaw = tryRunGit(['diff-tree', '--no-commit-id', '--name-only', '-r', sha]).stdout
    const files = filesRaw
      ? filesRaw
          .split('\n')
          .map((s) => s.trim())
          .filter(Boolean)
      : []
    commits.push({
      sha,
      shortSha: sha.slice(0, 8),
      date: date ?? '',
      subject,
      files,
      bucket: classifyCommit(subject, files),
    })
  }
  return commits
}

function filterNewReleases(releases: GithubRelease[], knownTags: Set<string>, stopAtTag: string): GithubRelease[] {
  const newer: GithubRelease[] = []
  for (const rel of releases) {
    if (rel.tag_name === stopAtTag || knownTags.has(rel.tag_name)) break
    newer.push(rel)
  }
  return newer
}

function resolveRefSha(ref: string, remote: string): string {
  const local = tryRunGit(['rev-parse', `${ref}^{commit}`])
  if (local.ok && local.stdout) return local.stdout

  /* Keep Rosco's local git tags clean: resolve upstream tags on demand via ls-remote. */
  const peeled = tryRunGit(['ls-remote', remote, `refs/tags/${ref}^{}`])
  const direct = peeled.stdout ? peeled : tryRunGit(['ls-remote', remote, `refs/tags/${ref}`])
  const sha = direct.stdout.split(/\s+/)[0]
  if (sha && /^[0-9a-f]{40}$/i.test(sha)) return sha

  throw new Error(`Cannot resolve baseline ref "${ref}" locally or on remote "${remote}".`)
}

function formatMarkdownDigest(params: {
  state: AuditState
  baseRef: string
  baseSha: string
  headSha: string
  headDate: string
  headSubject: string
  newReleases: GithubRelease[]
  commits: CommitSummary[]
  warnings: string[]
}): string {
  const { state, baseRef, baseSha, headSha, headDate, headSubject, newReleases, commits, warnings } = params
  const lines: string[] = []

  lines.push(`# Upstream Doop Audit Digest (${state.upstreamRepo})`)
  lines.push('')
  lines.push(
    `- **Baseline:** \`${baseRef}\` (\`${baseSha.slice(0, 8)}\`, last audited \`${state.lastAuditedAt}\`, release \`${state.lastAuditedRelease}\`)`,
  )
  lines.push(`- **Upstream HEAD:** \`${headSha.slice(0, 8)}\` (${headDate}) — ${headSubject}`)
  lines.push(`- **New commits:** ${commits.length}`)
  lines.push(`- **New GitHub releases:** ${newReleases.length}`)

  if (warnings.length > 0) {
    lines.push('')
    lines.push('## Warnings')
    for (const w of warnings) lines.push(`- ${w}`)
  }

  if (commits.length === 0 && newReleases.length === 0) {
    lines.push('')
    lines.push('Rosco is already audited up to the latest `upstream/main` commit. Nothing new to review.')
    return lines.join('\n')
  }

  if (newReleases.length > 0) {
    lines.push('')
    lines.push('## New GitHub Releases')
    for (const rel of newReleases) {
      const pub = rel.published_at ? rel.published_at.slice(0, 10) : 'unscheduled'
      lines.push('')
      lines.push(`### ${rel.tag_name} (${pub})`)
      lines.push(`URL: ${rel.html_url}`)
      if (rel.body && rel.body.trim()) {
        lines.push('')
        lines.push(rel.body.trim())
      } else {
        lines.push('')
        lines.push('_(No release body)_')
      }
    }
  }

  const bucketLabels: Array<[CommitBucket, string]> = [
    ['canvas-editor', 'Canvas / Editor / UI (High Relevance)'],
    ['frame-runtime', 'Frame Runtime (High Relevance)'],
    ['mcp-server-cli', 'Server / MCP / CLI (Evaluate Against Local-First Architecture)'],
    ['desktop-tauri', 'Desktop / Tauri (Compare With docs/plans/tauri-desktop.md)'],
    ['other', 'Other Commits'],
    ['skip-candidate', 'Likely Skip Candidates (iOS / Cloud DB / Auth / Telemetry)'],
  ]

  if (commits.length > 0) {
    lines.push('')
    lines.push('## Commits by Area')
    for (const [bucket, label] of bucketLabels) {
      const items = commits.filter((c) => c.bucket === bucket)
      if (items.length === 0) continue
      lines.push('')
      lines.push(`### ${label} (${items.length})`)
      for (const c of items) {
        const previewFiles = c.files.slice(0, 4).join(', ')
        const extra = c.files.length > 4 ? ` (+${c.files.length - 4} more)` : ''
        const fileNote = previewFiles ? ` — \`${previewFiles}\`${extra}` : ''
        lines.push(`- \`${c.shortSha}\` (${c.date}) ${c.subject}${fileNote}`)
      }
    }
  }

  lines.push('')
  lines.push('## Next Step')
  lines.push(
    'Inspect high-relevance commits with `git show <sha>`, verify affected Rosco files, rate Tiers 1–4, propose disjoint Hydrogen implementation waves, and run `bun run upstream:mark -- --note "..."` once reviewed.',
  )
  return lines.join('\n')
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2)
  const noFetch = argv.includes('--no-fetch')
  const asJson = argv.includes('--json')
  const doMark = argv.includes('--mark')
  const sinceOverride = parseArgValue(argv, '--since')
  const markNote = parseArgValue(argv, '--note')

  const state = readState()
  const warnings: string[] = []
  const remoteRef = `${state.upstreamRemote}/${state.upstreamBranch}`

  if (!noFetch) {
    const fetched = tryRunGit(['fetch', state.upstreamRemote, state.upstreamBranch, '--no-tags'])
    if (!fetched.ok) {
      warnings.push(`git fetch ${state.upstreamRemote} ${state.upstreamBranch} failed: ${fetched.stderr.trim()}`)
    }
  }

  const headCheck = tryRunGit(['rev-parse', remoteRef])
  if (!headCheck.ok) {
    throw new Error(
      `Cannot resolve ${remoteRef}. Ensure git remote "${state.upstreamRemote}" exists and run without --no-fetch.`,
    )
  }
  const headSha = headCheck.stdout
  const headMeta = runGit(['log', '-1', '--format=%ad%x1f%s', '--date=short', headSha]).split('\x1f')
  const headDate = headMeta[0] ?? ''
  const headSubject = headMeta[1] ?? ''

  const { releases, warning: releaseWarning } = await fetchGithubReleases(state.upstreamRepo)
  if (releaseWarning) warnings.push(releaseWarning)

  const knownReleaseTags = new Set<string>([
    state.lastAuditedRelease,
    ...state.history.flatMap((entry) => entry.releases),
  ])

  if (doMark) {
    const latestTag = releases[0]?.tag_name ?? state.lastAuditedRelease
    const newReleases = filterNewReleases(releases, knownReleaseTags, state.lastAuditedRelease)
    const today = new Date().toISOString().slice(0, 10)
    const prevShort = state.lastAuditedSha.slice(0, 8)
    const nextShort = headSha.slice(0, 8)

    const nextState: AuditState = {
      ...state,
      lastAuditedSha: headSha,
      lastAuditedRelease: latestTag,
      lastAuditedAt: today,
      history: [
        ...state.history,
        {
          date: today,
          range: `${prevShort}..${nextShort}`,
          releases: newReleases.map((r) => r.tag_name),
          adoptedSummary: markNote ?? 'Marked upstream audit watermark.',
        },
      ],
    }
    writeFileSync(STATE_PATH, `${JSON.stringify(nextState, null, 2)}\n`, 'utf8')
    console.log(
      `Updated upstream audit watermark to ${nextShort} (release ${latestTag}, date ${today}) in ${STATE_PATH}`,
    )
    return
  }

  const baseRef = sinceOverride ?? state.lastAuditedSha
  const baseSha = resolveRefSha(baseRef, state.upstreamRemote)
  const commits = collectCommits(baseSha, headSha)
  const newReleases = sinceOverride
    ? filterNewReleases(releases, new Set<string>(), sinceOverride)
    : filterNewReleases(releases, knownReleaseTags, state.lastAuditedRelease)

  if (asJson) {
    console.log(
      JSON.stringify(
        {
          repo: state.upstreamRepo,
          baseRef,
          baseSha,
          headSha,
          headDate,
          headSubject,
          aheadBy: commits.length,
          newReleases: newReleases.map((r) => ({
            tag: r.tag_name,
            publishedAt: r.published_at,
            url: r.html_url,
            body: r.body,
          })),
          commits,
          warnings,
        },
        null,
        2,
      ),
    )
    return
  }

  console.log(
    formatMarkdownDigest({
      state,
      baseRef,
      baseSha,
      headSha,
      headDate,
      headSubject,
      newReleases,
      commits,
      warnings,
    }),
  )
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exit(1)
})
