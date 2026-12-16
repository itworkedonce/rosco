import type { DefaultTreeAdapterTypes } from 'parse5'
import { isElementNode, isTextNode } from './sync.ts'

export interface ParsedCssDeclaration {
  value: string
  important: boolean
}

export interface ParsedSelectorStep {
  combinator: '>' | ' ' | null
  tag: string | null
  id: string | null
  classes: string[]
  attrs: Array<{ name: string; value: string | null }>
  nthOfType: number | null
  nthChild: number | null
}

export interface ParsedCssRule {
  selector: string
  selectors: string[]
  parsedSelectors: ParsedSelectorStep[][]
  declarations: Map<string, ParsedCssDeclaration>
}

const STYLE_HINT_PROPS = ['background', 'background-color', 'color', 'display', 'position'] as const

export function getElementAttr(el: DefaultTreeAdapterTypes.Element, name: string): string | null {
  const lower = name.toLowerCase()
  const found = el.attrs.find((a) => a.name.toLowerCase() === lower)
  return found ? found.value : null
}

export function findBodyElement(doc: DefaultTreeAdapterTypes.Document): DefaultTreeAdapterTypes.Element | null {
  for (const child of doc.childNodes) {
    if (!isElementNode(child)) continue
    if (child.tagName.toLowerCase() === 'body') return child
    if (child.tagName.toLowerCase() === 'html') {
      for (const inner of child.childNodes) {
        if (isElementNode(inner) && inner.tagName.toLowerCase() === 'body') return inner
      }
    }
  }
  return null
}

export function elementChildrenOf(node: DefaultTreeAdapterTypes.ParentNode): DefaultTreeAdapterTypes.Element[] {
  return node.childNodes.filter((n): n is DefaultTreeAdapterTypes.Element => isElementNode(n))
}

export function collectDescendantElements(
  root: DefaultTreeAdapterTypes.ParentNode,
  out: DefaultTreeAdapterTypes.Element[] = [],
): DefaultTreeAdapterTypes.Element[] {
  for (const child of root.childNodes) {
    if (!isElementNode(child)) continue
    out.push(child)
    collectDescendantElements(child, out)
  }
  return out
}

export function parseStyleMap(styleValue: string | null): Map<string, string> {
  const map = new Map<string, string>()
  if (!styleValue) return map
  let current = ''
  let parenDepth = 0
  let quote: string | null = null
  const parts: string[] = []

  for (let i = 0; i < styleValue.length; i++) {
    const ch = styleValue[i]!
    if (quote) {
      current += ch
      if (ch === quote && styleValue[i - 1] !== '\\') quote = null
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      current += ch
      continue
    }
    if (ch === '(') parenDepth += 1
    else if (ch === ')' && parenDepth > 0) parenDepth -= 1
    else if (ch === ';' && parenDepth === 0) {
      parts.push(current)
      current = ''
      continue
    }
    current += ch
  }
  if (current.trim()) parts.push(current)

  for (const part of parts) {
    const colon = part.indexOf(':')
    if (colon === -1) continue
    const prop = part.slice(0, colon).trim().toLowerCase()
    const val = part.slice(colon + 1).trim()
    if (prop && val) map.set(prop, val)
  }
  return map
}

export function collectCssText(root: DefaultTreeAdapterTypes.ParentNode): string {
  const parts: string[] = []
  for (const child of root.childNodes) {
    if (!isElementNode(child)) continue
    if (child.tagName.toLowerCase() === 'style') {
      for (const n of child.childNodes) {
        if (isTextNode(n)) parts.push(n.value)
      }
    } else {
      parts.push(collectCssText(child))
    }
  }
  return parts.join('\n')
}

export function splitSelectorTokens(selector: string): string[] {
  const tokens: string[] = []
  let current = ''
  let parenDepth = 0
  let bracketDepth = 0
  let quote: string | null = null
  for (let i = 0; i < selector.length; i++) {
    const ch = selector[i]!
    if (quote) {
      current += ch
      if (ch === quote && selector[i - 1] !== '\\') quote = null
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      current += ch
      continue
    }
    if (ch === '[') bracketDepth += 1
    else if (ch === ']' && bracketDepth > 0) bracketDepth -= 1
    else if (ch === '(') parenDepth += 1
    else if (ch === ')' && parenDepth > 0) parenDepth -= 1
    if (parenDepth === 0 && bracketDepth === 0) {
      if (ch === '>') {
        if (current.trim()) tokens.push(current.trim())
        tokens.push('>')
        current = ''
        continue
      }
      if (/\s/.test(ch)) {
        if (current.trim()) {
          tokens.push(current.trim())
          current = ''
        }
        continue
      }
    }
    current += ch
  }
  if (current.trim()) tokens.push(current.trim())
  return tokens
}

export function parseSimpleSelector(raw: string, combinator: '>' | ' ' | null): ParsedSelectorStep {
  let rest = raw.trim()
  let nthOfType: number | null = null
  let nthChild: number | null = null

  rest = rest.replace(/:nth-of-type\((\d+)\)/gi, (_, n: string) => {
    nthOfType = Number(n)
    return ''
  })
  rest = rest.replace(/:nth-child\((\d+)\)/gi, (_, n: string) => {
    nthChild = Number(n)
    return ''
  })

  const attrs: Array<{ name: string; value: string | null }> = []
  rest = rest.replace(/\[([^\]]+)\]/g, (_, inner: string) => {
    const eq = inner.indexOf('=')
    if (eq === -1) {
      attrs.push({ name: inner.trim().toLowerCase(), value: null })
    } else {
      const name = inner.slice(0, eq).trim().toLowerCase()
      const rawVal = inner.slice(eq + 1).trim()
      const value =
        (rawVal.startsWith('"') && rawVal.endsWith('"')) || (rawVal.startsWith("'") && rawVal.endsWith("'"))
          ? rawVal.slice(1, -1)
          : rawVal
      attrs.push({ name, value })
    }
    return ''
  })

  let id: string | null = null
  const classes: string[] = []
  rest = rest.replace(/#([^.#:\s]+)/g, (_, val: string) => {
    id = val.replace(/\\(.)/g, '$1')
    return ''
  })
  rest = rest.replace(/\.([^.#:\s]+)/g, (_, cls: string) => {
    classes.push(cls.replace(/\\(.)/g, '$1'))
    return ''
  })

  const cleanTag = rest.replace(/\\(.)/g, '$1').trim().toLowerCase()
  const tag = cleanTag && cleanTag !== '*' ? cleanTag : null
  return { combinator, tag, id, classes, attrs, nthOfType, nthChild }
}

export function parseSelectorSteps(selector: string): ParsedSelectorStep[] | null {
  const clean = selector.trim()
  if (!clean) return null
  const tokens = splitSelectorTokens(clean)
  if (tokens.length === 0) return null
  const steps: ParsedSelectorStep[] = []
  let pendingCombinator: '>' | ' ' | null = null
  for (const token of tokens) {
    if (token === '>') {
      pendingCombinator = '>'
      continue
    }
    if (token === '+' || token === '~') return null
    steps.push(parseSimpleSelector(token, steps.length === 0 ? null : (pendingCombinator ?? ' ')))
    pendingCombinator = null
  }
  return steps.length > 0 ? steps : null
}

export function matchesSelectorStep(el: DefaultTreeAdapterTypes.Element, step: ParsedSelectorStep): boolean {
  if (step.tag && el.tagName.toLowerCase() !== step.tag) return false
  if (step.id !== null && getElementAttr(el, 'id') !== step.id) return false
  if (step.classes.length > 0) {
    const clsSet = new Set((getElementAttr(el, 'class') ?? '').split(/\s+/).filter(Boolean))
    for (const c of step.classes) {
      if (!clsSet.has(c)) return false
    }
  }
  for (const attr of step.attrs) {
    const actual = getElementAttr(el, attr.name)
    if (actual === null) return false
    if (attr.value !== null && actual !== attr.value) return false
  }
  if (step.nthOfType !== null && el.parentNode) {
    let idx = 0
    const tag = el.tagName.toLowerCase()
    for (const sib of elementChildrenOf(el.parentNode)) {
      if (sib.tagName.toLowerCase() === tag) {
        idx += 1
        if (sib === el) break
      }
    }
    if (idx !== step.nthOfType) return false
  }
  if (step.nthChild !== null && el.parentNode) {
    const idx = elementChildrenOf(el.parentNode).indexOf(el) + 1
    if (idx !== step.nthChild) return false
  }
  return true
}

export function elementMatchesSteps(
  el: DefaultTreeAdapterTypes.Element,
  steps: readonly ParsedSelectorStep[],
): boolean {
  if (steps.length === 0) return false

  const matchFrom = (node: DefaultTreeAdapterTypes.Element, idx: number): boolean => {
    const step = steps[idx]!
    if (!matchesSelectorStep(node, step)) return false
    if (idx === 0) return true
    const parent = node.parentNode
    if (!parent || !isElementNode(parent)) return false
    if (step.combinator === '>') {
      return matchFrom(parent, idx - 1)
    }
    let anc: DefaultTreeAdapterTypes.ParentNode | null = parent
    while (anc && isElementNode(anc)) {
      if (matchFrom(anc, idx - 1)) return true
      anc = anc.parentNode
    }
    return false
  }

  return matchFrom(el, steps.length - 1)
}

export function elementMatchesSelector(el: DefaultTreeAdapterTypes.Element, selector: string): boolean {
  const steps = parseSelectorSteps(selector)
  if (!steps) return false
  return elementMatchesSteps(el, steps)
}

export function ruleMatchesElement(el: DefaultTreeAdapterTypes.Element, rule: ParsedCssRule): boolean {
  return rule.parsedSelectors.some((steps) => elementMatchesSteps(el, steps))
}

export function parseStylesheetRules(cssText: string): ParsedCssRule[] {
  if (!cssText.trim()) return []
  const cleaned = cssText
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/@(?:keyframes|-webkit-keyframes|font-face|property)\b[^{]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/gi, '')
    .replace(/@(?:import|charset|namespace)\b[^;]*;/gi, '')

  const rules: ParsedCssRule[] = []
  const ruleRe = /([^{}@]+)\{([^{}]*)\}/g
  let match: RegExpExecArray | null
  while ((match = ruleRe.exec(cleaned)) !== null) {
    const rawSelector = match[1]?.trim() ?? ''
    const body = match[2]?.trim() ?? ''
    if (!rawSelector || !body) continue
    const rawDecls = parseStyleMap(body)
    if (rawDecls.size === 0) continue
    const declarations = new Map<string, ParsedCssDeclaration>()
    for (const [prop, rawVal] of rawDecls) {
      const important = /!\s*important\s*$/i.test(rawVal)
      const value = rawVal.replace(/!\s*important\s*$/i, '').trim()
      if (value) {
        declarations.set(prop, { value, important })
      }
    }
    if (declarations.size === 0) continue
    const selectors = rawSelector
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.length > 0 && !s.includes(':hover') && !s.includes(':focus') && !s.includes('::'))
    if (selectors.length === 0) continue
    const parsedSelectors = selectors
      .map((sel) => parseSelectorSteps(sel))
      .filter((steps): steps is ParsedSelectorStep[] => steps !== null)
    if (parsedSelectors.length === 0) continue
    rules.push({ selector: rawSelector, selectors, parsedSelectors, declarations })
  }
  return rules
}

export function computeElementStyleHints(
  el: DefaultTreeAdapterTypes.Element,
  cssRules: readonly ParsedCssRule[],
): Record<string, string> {
  const hints: Record<string, string> = {}
  const importantProps = new Set<string>()

  for (const rule of cssRules) {
    if (!ruleMatchesElement(el, rule)) continue
    for (const prop of STYLE_HINT_PROPS) {
      const decl = rule.declarations.get(prop)
      if (!decl) continue
      if (decl.important || !importantProps.has(prop)) {
        hints[prop] = decl.value
        if (decl.important) importantProps.add(prop)
      }
    }
  }

  const inlineMap = parseStyleMap(getElementAttr(el, 'style'))
  for (const prop of STYLE_HINT_PROPS) {
    const rawVal = inlineMap.get(prop)
    if (!rawVal) continue
    const inlineImportant = /!\s*important\s*$/i.test(rawVal)
    const cleanVal = rawVal.replace(/!\s*important\s*$/i, '').trim()
    if (cleanVal && (inlineImportant || !importantProps.has(prop))) {
      hints[prop] = cleanVal
    }
  }
  return hints
}

export function isFlexOrGridContainer(
  doc: DefaultTreeAdapterTypes.Document,
  el: DefaultTreeAdapterTypes.Element,
  preParsedRules?: readonly ParsedCssRule[],
): boolean {
  const inlineDisplay = (parseStyleMap(getElementAttr(el, 'style')).get('display') ?? '')
    .replace(/!\s*important\s*$/i, '')
    .trim()
    .toLowerCase()
  if (/^(?:inline-)?(?:flex|grid)$/.test(inlineDisplay)) return true
  const rules = preParsedRules ?? parseStylesheetRules(collectCssText(doc))
  const display = computeElementStyleHints(el, rules).display?.toLowerCase() ?? ''
  return /^(?:inline-)?(?:flex|grid)$/.test(display)
}

export function findElementByCssSelector(
  doc: DefaultTreeAdapterTypes.Document,
  selector: string,
): DefaultTreeAdapterTypes.Element | null {
  const steps = parseSelectorSteps(selector)
  if (!steps || steps.length === 0) return null

  const body = findBodyElement(doc)
  const firstStep = steps[0]!
  let matches: DefaultTreeAdapterTypes.Element[] = []

  if (firstStep.tag === 'html') {
    matches = collectDescendantElements(doc).filter((el) => matchesSelectorStep(el, firstStep))
  } else if (firstStep.tag === 'body' && body && matchesSelectorStep(body, firstStep)) {
    matches = [body]
  } else {
    const searchRoot: DefaultTreeAdapterTypes.ParentNode = body ?? doc
    matches = collectDescendantElements(searchRoot).filter((el) => matchesSelectorStep(el, firstStep))
  }

  for (let i = 1; i < steps.length; i++) {
    const step = steps[i]!
    const next: DefaultTreeAdapterTypes.Element[] = []
    const seen = new Set<DefaultTreeAdapterTypes.Element>()
    for (const parent of matches) {
      const pool = step.combinator === '>' ? elementChildrenOf(parent) : collectDescendantElements(parent)
      for (const candidate of pool) {
        if (!seen.has(candidate) && matchesSelectorStep(candidate, step)) {
          seen.add(candidate)
          next.push(candidate)
        }
      }
    }
    matches = next
    if (matches.length === 0) return null
  }

  return matches[0] ?? null
}
