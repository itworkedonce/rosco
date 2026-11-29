import type { TokenDeltaSummary, TokenHint } from '../../local-contracts/src/index.ts'
import type { DesignToken } from '../../../shared/designTokens.ts'
import type { MissingTokenReference, TokenDiffReport, TokenGardenReport } from '../../../shared/types.ts'

const TOKEN_STYLE_BLOCK_RE = /<style\b[^>]*\bdata-doop-tokens\b[^>]*>[\s\S]*?<\/style>/gi
const VAR_REF_RE = /var\(\s*(--[a-zA-Z0-9_-]+)\s*(?:,[^)]*)?\)/g
const LOCAL_PROP_DECL_RE = /(?:^|[;{\s])(--[a-zA-Z0-9_-]+)\s*:/g
const HEX_COLOR_RE = /#[0-9a-fA-F]{3,8}\b/g
const PX_OR_REM_RE = /\b(\d+(?:\.\d+)?(?:px|rem))\b/g

export function extractVarReferences(html: string): Set<string> {
  const cleaned = html.replace(TOKEN_STYLE_BLOCK_RE, '')
  const refs = new Set<string>()
  VAR_REF_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = VAR_REF_RE.exec(cleaned)) !== null) {
    refs.add(match[1]!)
  }
  return refs
}

function extractLocalCustomPropDefs(html: string): Set<string> {
  const cleaned = html.replace(TOKEN_STYLE_BLOCK_RE, '')
  const defs = new Set<string>()
  LOCAL_PROP_DECL_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = LOCAL_PROP_DECL_RE.exec(cleaned)) !== null) {
    defs.add(match[1]!)
  }
  return defs
}

/**
 * Incremental in-memory index mapping artifactId -> Set<tokenName>.
 * Keeps token reference lookups and unused-token checks sub-2ms on file updates.
 */
export class TokenUsageIndex {
  private readonly byArtifact = new Map<string, Set<string>>()

  updateArtifact(artifactId: string, html: string): void {
    this.byArtifact.set(artifactId, extractVarReferences(html))
  }

  deleteArtifact(artifactId: string): void {
    this.byArtifact.delete(artifactId)
  }

  clear(): void {
    this.byArtifact.clear()
  }

  getTokensForArtifact(artifactId: string): ReadonlySet<string> {
    return this.byArtifact.get(artifactId) ?? new Set<string>()
  }

  getReferencingArtifacts(tokenName: string): string[] {
    const out: string[] = []
    for (const [artifactId, refs] of this.byArtifact) {
      if (refs.has(tokenName)) out.push(artifactId)
    }
    return out.sort()
  }

  getAllReferencedTokens(): Set<string> {
    const out = new Set<string>()
    for (const refs of this.byArtifact.values()) {
      for (const name of refs) out.add(name)
    }
    return out
  }

  entries(): IterableIterator<[string, Set<string>]> {
    return this.byArtifact.entries()
  }
}

function collectAliasedTokens(tokens: readonly DesignToken[]): Set<string> {
  const aliased = new Set<string>()
  for (const token of tokens) {
    VAR_REF_RE.lastIndex = 0
    let match: RegExpExecArray | null
    while ((match = VAR_REF_RE.exec(token.value)) !== null) {
      aliased.add(match[1]!)
    }
    if (token.themes) {
      for (const themeVal of Object.values(token.themes)) {
        VAR_REF_RE.lastIndex = 0
        while ((match = VAR_REF_RE.exec(themeVal)) !== null) {
          aliased.add(match[1]!)
        }
      }
    }
  }
  return aliased
}

function themesEqual(a?: Record<string, string>, b?: Record<string, string>): boolean {
  const keysA = a ? Object.keys(a).sort() : []
  const keysB = b ? Object.keys(b).sort() : []
  if (keysA.length !== keysB.length) return false
  for (let i = 0; i < keysA.length; i++) {
    const k = keysA[i]!
    if (k !== keysB[i] || a?.[k] !== b?.[k]) return false
  }
  return true
}

/**
 * Diff `baseTokens` (captured at session start) against `activeTokens` in memory (< 0.5 ms).
 */
export function diffSessionTokens(
  baseTokens: readonly DesignToken[],
  activeTokens: readonly DesignToken[],
  usageIndex: TokenUsageIndex,
  sessionOverrideCss = '',
): TokenDiffReport {
  const baseMap = new Map(baseTokens.map((t) => [t.name, t]))
  const activeMap = new Map(activeTokens.map((t) => [t.name, t]))

  const added: Array<{ name: string; value: string }> = []
  const edited: Array<{ name: string; baseValue: string; currentValue: string }> = []
  const removed: Array<{ name: string; baseValue: string }> = []

  for (const active of activeTokens) {
    const prev = baseMap.get(active.name)
    if (!prev) {
      added.push({ name: active.name, value: active.value })
    } else if (prev.value !== active.value || !themesEqual(prev.themes, active.themes)) {
      edited.push({ name: active.name, baseValue: prev.value, currentValue: active.value })
    }
  }

  for (const prev of baseTokens) {
    if (!activeMap.has(prev.name)) {
      removed.push({ name: prev.name, baseValue: prev.value })
    }
  }

  const referenced = usageIndex.getAllReferencedTokens()
  const aliased = collectAliasedTokens(activeTokens)
  const unused: string[] = []
  for (const active of activeTokens) {
    if (!referenced.has(active.name) && !aliased.has(active.name)) {
      unused.push(active.name)
    }
  }

  const summary = `Tokens: +${added.length} new · ${edited.length} edited`

  return {
    added,
    edited,
    removed,
    unused,
    summary,
    baselineTokens: [...baseTokens],
    sessionOverrideCss,
  }
}

export function toTokenDeltaSummary(diff: TokenDiffReport): TokenDeltaSummary {
  return {
    added: diff.added.map((a) => a.name),
    edited: diff.edited.map((e) => e.name),
    removed: diff.removed.map((r) => r.name),
    unused: diff.unused,
    summary: diff.summary,
  }
}

function similarityScore(missingName: string, candidateName: string): number {
  const cleanA = missingName.replace(/^--/, '').toLowerCase()
  const cleanB = candidateName.replace(/^--/, '').toLowerCase()
  if (cleanA === cleanB) return 1

  const segsA = cleanA.split(/[-_]+/).filter(Boolean)
  const segsB = cleanB.split(/[-_]+/).filter(Boolean)
  const setB = new Set(segsB)

  let overlap = 0
  for (const seg of segsA) {
    if (setB.has(seg)) overlap += 1
  }
  const sameCategory = segsA[0] && segsA[0] === segsB[0] ? 0.35 : 0
  const jaccard = segsA.length + segsB.length > 0 ? (2 * overlap) / (segsA.length + segsB.length) : 0

  // Character bigram Dice coefficient for fuzzy stem matching (e.g. --color-accent-2 -> --color-accent).
  const bigrams = (s: string): string[] => {
    const out: string[] = []
    for (let i = 0; i < s.length - 1; i++) out.push(s.slice(i, i + 2))
    return out
  }
  const bgA = bigrams(cleanA)
  const bgB = bigrams(cleanB)
  const countB = new Map<string, number>()
  for (const bg of bgB) countB.set(bg, (countB.get(bg) ?? 0) + 1)
  let hits = 0
  for (const bg of bgA) {
    const c = countB.get(bg) ?? 0
    if (c > 0) {
      hits += 1
      countB.set(bg, c - 1)
    }
  }
  const dice = bgA.length + bgB.length > 0 ? (2 * hits) / (bgA.length + bgB.length) : 0

  return Number(Math.min(0.99, sameCategory * 0.4 + jaccard * 0.45 + dice * 0.4).toFixed(3))
}

/**
 * Scan artifacts for `var(--*)` references not declared in active `tokens.css`
 * and suggest the closest semantic tokens.
 */
export function findMissingTokens(
  artifacts: Iterable<{ id: string; html: string }>,
  activeTokens: readonly DesignToken[],
): MissingTokenReference[] {
  const activeSet = new Set(activeTokens.map((t) => t.name))
  const missingMap = new Map<string, { artifactIds: Set<string>; occurrences: number }>()

  for (const artifact of artifacts) {
    const cleaned = artifact.html.replace(TOKEN_STYLE_BLOCK_RE, '')
    const localDefs = extractLocalCustomPropDefs(cleaned)
    VAR_REF_RE.lastIndex = 0
    let match: RegExpExecArray | null
    while ((match = VAR_REF_RE.exec(cleaned)) !== null) {
      const tokenName = match[1]!
      if (activeSet.has(tokenName) || localDefs.has(tokenName)) continue
      const entry = missingMap.get(tokenName) ?? { artifactIds: new Set<string>(), occurrences: 0 }
      entry.artifactIds.add(artifact.id)
      entry.occurrences += 1
      missingMap.set(tokenName, entry)
    }
  }

  const results: MissingTokenReference[] = []
  for (const [tokenName, info] of missingMap) {
    const suggestions = activeTokens
      .map((t) => ({ name: t.name, value: t.value, score: similarityScore(tokenName, t.name) }))
      .sort((a, b) => b.score - a.score)
      .slice(0, 5)
    results.push({
      tokenName,
      artifactIds: [...info.artifactIds].sort(),
      occurrences: info.occurrences,
      suggestions,
    })
  }

  return results.sort((a, b) => b.occurrences - a.occurrences || a.tokenName.localeCompare(b.tokenName))
}

/**
 * Replace all occurrences of missing `var(--old)` references in an HTML string using `replacements`.
 */
export function replaceMissingTokenRefsInHtml(
  html: string,
  replacements: Readonly<Record<string, string>>,
): { html: string; changed: boolean } {
  let next = html
  let changed = false
  for (const [fromRaw, toRaw] of Object.entries(replacements)) {
    const from = fromRaw.trim()
    const to = toRaw.trim()
    if (!from.startsWith('--') || !to.startsWith('--') || from === to) continue
    const escaped = from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const re = new RegExp(`var\\(\\s*${escaped}(\\s*(?:,[^)]*)?)\\)`, 'g')
    const replaced = next.replace(re, (_m, fallback: string) => {
      changed = true
      return `var(${to}${fallback})`
    })
    next = replaced
  }
  return { html: next, changed }
}

/**
 * Identify duplicate token values and zero-reference unused tokens for Token Gardening.
 */
export function gardenTokens(activeTokens: readonly DesignToken[], usageIndex: TokenUsageIndex): TokenGardenReport {
  const byValue = new Map<string, string[]>()
  for (const token of activeTokens) {
    const norm = token.value.trim().toLowerCase()
    const list = byValue.get(norm) ?? []
    list.push(token.name)
    byValue.set(norm, list)
  }

  const duplicates: Array<{ value: string; tokens: string[] }> = []
  for (const [value, tokens] of byValue) {
    if (tokens.length >= 2) {
      duplicates.push({ value, tokens: [...tokens].sort() })
    }
  }

  const referenced = usageIndex.getAllReferencedTokens()
  const aliased = collectAliasedTokens(activeTokens)
  const unused = activeTokens
    .filter((t) => !referenced.has(t.name) && !aliased.has(t.name))
    .map((t) => t.name)
    .sort()

  return {
    duplicates,
    unused,
    totalTokens: activeTokens.length,
  }
}

function stripVarForHints(input: string): string {
  return input.replace(/var\([^)]*\)/gi, ' ')
}

/**
 * Suggest matching `tokens.css` variables when raw hex colors or px/rem lengths are written.
 */
export function suggestTokenHints(
  rawInputs: string | Readonly<Record<string, string | number | null>>,
  activeTokens: readonly DesignToken[],
): TokenHint[] {
  if (activeTokens.length === 0) return []
  const hints: TokenHint[] = []
  const seen = new Set<string>()
  const colorTokens = activeTokens.filter((t) => t.type === 'color' || /^#|^rgb|^hsl|^oklch/i.test(t.value))
  const lengthTokens = activeTokens.filter((t) => t.type === 'spacing' || t.type === 'radius' || t.type === 'fontSize')

  const inspectPair = (property: string | undefined, valueStr: string): void => {
    const outside = stripVarForHints(valueStr)
    HEX_COLOR_RE.lastIndex = 0
    let hexMatch: RegExpExecArray | null
    while ((hexMatch = HEX_COLOR_RE.exec(outside)) !== null) {
      const raw = hexMatch[0]
      if (seen.has(`${property ?? ''}:${raw}`) || hints.length >= 5) continue
      const exact = colorTokens.find((t) => t.value.trim().toLowerCase() === raw.toLowerCase())
      const fallback = exact ?? colorTokens[0]
      if (fallback) {
        seen.add(`${property ?? ''}:${raw}`)
        hints.push({
          ...(property ? { property } : {}),
          rawValue: raw,
          suggestedToken: fallback.name,
          tokenValue: fallback.value,
          reason: exact
            ? `Raw color ${raw} exactly matches token ${fallback.name}.`
            : `Raw color ${raw} detected; consider using a semantic color token such as ${fallback.name} (${fallback.value}).`,
        })
      }
    }

    PX_OR_REM_RE.lastIndex = 0
    let lenMatch: RegExpExecArray | null
    while ((lenMatch = PX_OR_REM_RE.exec(outside)) !== null) {
      const raw = lenMatch[1]!
      if (parseFloat(raw) === 0 || seen.has(`${property ?? ''}:${raw}`) || hints.length >= 5) continue
      const exact = lengthTokens.find((t) => t.value.trim().toLowerCase() === raw.toLowerCase())
      const preferred =
        exact ??
        lengthTokens.find((t) => (property?.includes('radius') ? t.type === 'radius' : t.type === 'spacing')) ??
        lengthTokens[0]
      if (preferred) {
        seen.add(`${property ?? ''}:${raw}`)
        hints.push({
          ...(property ? { property } : {}),
          rawValue: raw,
          suggestedToken: preferred.name,
          tokenValue: preferred.value,
          reason: exact
            ? `Raw length ${raw} matches token ${preferred.name}.`
            : `Raw length ${raw} detected; consider using a scale token like ${preferred.name} (${preferred.value}).`,
        })
      }
    }
  }

  if (typeof rawInputs === 'string') {
    const cleaned = rawInputs.replace(TOKEN_STYLE_BLOCK_RE, '')
    inspectPair(undefined, cleaned)
  } else {
    for (const [prop, val] of Object.entries(rawInputs)) {
      if (typeof val === 'string' || typeof val === 'number') {
        inspectPair(prop, String(val))
      }
    }
  }

  return hints
}
