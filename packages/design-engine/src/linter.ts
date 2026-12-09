import * as parse5 from 'parse5'
import type { DefaultTreeAdapterTypes } from 'parse5'
import type { DesignArtifact } from '../../local-contracts/src/index.ts'
import { isElementNode, isTextNode, validateDataFieldPath } from './sync.ts'

export interface TokenLintIssue {
  kind: 'hardcoded_color' | 'hardcoded_spacing_or_radius' | 'forbidden_syntax' | 'invalid_data_field'
  property?: string
  value?: string
  message: string
}

export interface TokenLintResult {
  ok: boolean
  skipped?: boolean
  durationMs: number
  issues: TokenLintIssue[]
}

const HARDCODED_COLOR_RE = /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?)\([^)]*\)/gi
const RAW_LENGTH_RE = /(?:^|[\s,])(-?(?:\d+\.?\d*|\.\d+)(?:px|rem|em))\b/gi
const SPACING_OR_RADIUS_PROP_RE =
  /^(?:padding(?:-(?:top|right|bottom|left|inline|inline-start|inline-end|block|block-start|block-end))?|margin(?:-(?:top|right|bottom|left|inline|inline-start|inline-end|block|block-start|block-end))?|gap|row-gap|column-gap|border-radius|border-(?:top|bottom)-(?:left|right)-radius)$/i
const FORBIDDEN_ATTRS = new Set(['data-bind', 'data-loop', 'shadowrootmode'])

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '')
}

function stripVarCalls(value: string): string {
  let out = ''
  let i = 0
  while (i < value.length) {
    if (value.slice(i, i + 4).toLowerCase() === 'var(') {
      let depth = 1
      i += 4
      while (i < value.length && depth > 0) {
        if (value[i] === '(') depth += 1
        else if (value[i] === ')') depth -= 1
        i += 1
      }
      out += ' '
      continue
    }
    out += value[i]
    i += 1
  }
  return out
}

function isZeroLength(token: string): boolean {
  const num = parseFloat(token)
  return Number.isFinite(num) && num === 0
}

function checkDeclarations(
  declsText: string,
  issues: TokenLintIssue[],
  availableHint: string,
  allowCustomPropDefinitions: boolean,
): void {
  const parts = declsText.split(';')
  for (const part of parts) {
    const colon = part.indexOf(':')
    if (colon === -1) continue
    const prop = part.slice(0, colon).trim()
    const rawVal = part.slice(colon + 1).trim()
    if (!prop || !rawVal) continue
    if (allowCustomPropDefinitions && prop.startsWith('--')) continue

    const outsideVar = stripVarCalls(rawVal)
    HARDCODED_COLOR_RE.lastIndex = 0
    let colorMatch: RegExpExecArray | null
    while ((colorMatch = HARDCODED_COLOR_RE.exec(outsideVar)) !== null) {
      issues.push({
        kind: 'hardcoded_color',
        property: prop,
        value: colorMatch[0],
        message: `Hardcoded color "${colorMatch[0]}" on "${prop}". Use a token from tokens.css${availableHint}.`,
      })
    }

    if (SPACING_OR_RADIUS_PROP_RE.test(prop)) {
      RAW_LENGTH_RE.lastIndex = 0
      let lenMatch: RegExpExecArray | null
      while ((lenMatch = RAW_LENGTH_RE.exec(outsideVar)) !== null) {
        const len = lenMatch[1]!
        if (isZeroLength(len)) continue
        issues.push({
          kind: 'hardcoded_spacing_or_radius',
          property: prop,
          value: len,
          message: `Hardcoded ${prop} value "${len}". Use a spacing/radius token from tokens.css${availableHint}.`,
        })
      }
    }
  }
}

function scanStylesheet(css: string, issues: TokenLintIssue[], availableHint: string): void {
  const cleaned = stripCssComments(css)
  // Match innermost declaration blocks while detecting :root / [data-theme=...] blocks
  const blockRe = /([^{}]*)\{([^{}]*)\}/g
  let match: RegExpExecArray | null
  while ((match = blockRe.exec(cleaned)) !== null) {
    const selector = match[1]!.trim()
    const body = match[2]!
    const isTokenDefBlock = /^:root\b|\[data-(?:rosco-)?theme\b/i.test(selector)
    checkDeclarations(body, issues, availableHint, isTokenDefBlock)
  }
}

function extractAvailableTokenHint(tokensCss?: string): string {
  if (!tokensCss) return ''
  const names: string[] = []
  for (const m of tokensCss.matchAll(/(--(?:color|space|spacing|radius)-[a-zA-Z0-9_-]+)\s*:/g)) {
    if (names.length < 4 && !names.includes(m[1]!)) names.push(m[1]!)
  }
  return names.length > 0 ? ` (e.g. var(${names[0]}))` : ''
}

export function checkTokens(
  artifact: Pick<DesignArtifact, 'id' | 'projection'>,
  html: string,
  tokensCss?: string,
): TokenLintResult {
  const start = performance.now()
  if (artifact.projection === 'scratchpad' || artifact.id.endsWith('.scratchpad')) {
    return {
      ok: true,
      skipped: true,
      durationMs: performance.now() - start,
      issues: [],
    }
  }

  const issues: TokenLintIssue[] = []
  const availableHint = extractAvailableTokenHint(tokensCss)
  const doc = parse5.parse(html)

  const walk = (parent: DefaultTreeAdapterTypes.ParentNode): void => {
    for (const child of parent.childNodes) {
      if (isTextNode(child)) {
        if (child.value.includes('{{')) {
          issues.push({
            kind: 'forbidden_syntax',
            value: '{{...}}',
            message: 'Mustache "{{...}}" interpolation is forbidden in pure HTML5 artifacts.',
          })
        }
        continue
      }
      if (!isElementNode(child)) continue

      const tag = child.tagName.toLowerCase()
      if (tag === 'style') {
        const isEngineTokens = child.attrs.some((a) => a.name.toLowerCase() === 'data-rosco-tokens')
        if (!isEngineTokens) {
          let cssText = ''
          for (const c of child.childNodes) {
            if (isTextNode(c)) cssText += c.value
          }
          scanStylesheet(cssText, issues, availableHint)
        }
        continue
      }

      for (const attr of child.attrs) {
        const lower = attr.name.toLowerCase()
        if (FORBIDDEN_ATTRS.has(lower)) {
          issues.push({
            kind: 'forbidden_syntax',
            property: attr.name,
            message: `Forbidden attribute "${attr.name}" on <${tag}>.`,
          })
        }
        if (attr.value.includes('{{')) {
          issues.push({
            kind: 'forbidden_syntax',
            property: attr.name,
            value: attr.value,
            message: `Mustache "{{...}}" interpolation is forbidden in attribute "${attr.name}".`,
          })
        }
        if (lower === 'data-field') {
          const check = validateDataFieldPath(attr.value)
          if (!check.ok) {
            issues.push({
              kind: 'invalid_data_field',
              property: 'data-field',
              value: attr.value,
              message: check.warning,
            })
          }
        }
        if (lower === 'style') {
          checkDeclarations(attr.value, issues, availableHint, false)
        }
      }

      walk(child)
    }
  }

  walk(doc)

  return {
    ok: issues.length === 0,
    durationMs: performance.now() - start,
    issues,
  }
}
