import { api } from '../api'
import { pickedSelectors, useStore } from '../store'

export interface McpToolCatalogEntry {
  name: string
  description?: string
  inputSchema: Record<string, unknown>
}

const ARTBOARD_STYLE_HINT_PROPS = ['background', 'background-color', 'color', 'display', 'position'] as const
const MAX_TREE_NODES = 45
const MAX_TREE_DEPTH = 5
const TOKEN_STYLE_RE = /<style\b[^>]*\bdata-rosco-tokens\b[^>]*>[\s\S]*?<\/style>/gi
const VOID_HTML_TAGS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
])

interface SimpleCssRule {
  selectors: string[]
  styles: Record<string, string>
}

interface ParsedLightNode {
  tag: string
  roscoId: string
  idAttr: string
  classes: string[]
  inlineStyle: string
  text: string
  children: ParsedLightNode[]
}

function parseInlineStyleHints(rawStyle: string | null | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  if (!rawStyle) return out
  for (const part of rawStyle.split(';')) {
    const colon = part.indexOf(':')
    if (colon === -1) continue
    const prop = part.slice(0, colon).trim().toLowerCase()
    const val = part
      .slice(colon + 1)
      .replace(/!\s*important\s*$/i, '')
      .trim()
    if (val && (ARTBOARD_STYLE_HINT_PROPS as readonly string[]).includes(prop)) {
      out[prop] = val
    }
  }
  return out
}

export function extractArtboardStyleSummary(html: string | undefined): string {
  if (!html) return ''
  const cleaned = html.replace(TOKEN_STYLE_RE, '')
  const blocks: string[] = []
  const styleRe = /<style\b[^>]*>([\s\S]*?)<\/style>/gi
  let match: RegExpExecArray | null
  while ((match = styleRe.exec(cleaned)) !== null) {
    const css = (match[1] ?? '')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\s+/g, ' ')
      .trim()
    if (css) blocks.push(css)
  }
  const combined = blocks.join('\n')
  if (!combined) return ''
  return combined.length > 1400 ? `${combined.slice(0, 1397)}...` : combined
}

function parseCompactCssRules(cssText: string): SimpleCssRule[] {
  if (!cssText.trim()) return []
  const cleaned = cssText
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/@(?:keyframes|-webkit-keyframes|font-face)\b[^{]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/gi, '')
  const rules: SimpleCssRule[] = []
  const ruleRe = /([^{}@]+)\{([^{}]*)\}/g
  let match: RegExpExecArray | null
  while ((match = ruleRe.exec(cleaned)) !== null) {
    const selRaw = match[1]?.trim() ?? ''
    const body = match[2]?.trim() ?? ''
    if (!selRaw || !body) continue
    const styles = parseInlineStyleHints(body)
    if (Object.keys(styles).length === 0) continue
    const selectors = selRaw
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.length > 0 && !s.includes(':hover') && !s.includes(':focus') && !s.includes('::'))
    if (selectors.length > 0) rules.push({ selectors, styles })
  }
  return rules
}

function simpleRuleMatchesNode(
  node: { tag: string; idAttr: string; classes: string[]; roscoId: string },
  selector: string,
): boolean {
  // Check the rightmost compound selector for fast style-hint matching
  const right =
    selector
      .trim()
      .split(/[\s>]+/)
      .at(-1)
      ?.trim() ?? ''
  if (!right || right === '*') return right === '*'
  if (right.startsWith('[data-rosco-id=')) {
    const val = right.slice('[data-rosco-id='.length, -1).replace(/^["']|["']$/g, '')
    return Boolean(node.roscoId && node.roscoId === val)
  }
  const tagMatch = /^([a-zA-Z0-9-]+)/.exec(right)
  if (tagMatch && tagMatch[1]!.toLowerCase() !== node.tag) return false
  const idMatch = /#([a-zA-Z0-9_-]+)/.exec(right)
  if (idMatch && idMatch[1] !== node.idAttr) return false
  for (const cm of right.matchAll(/\.([a-zA-Z0-9_-]+)/g)) {
    if (!node.classes.includes(cm[1]!)) return false
  }
  return Boolean(tagMatch || idMatch || right.includes('.'))
}

function resolveStyleHintsForNode(
  node: { tag: string; idAttr: string; classes: string[]; roscoId: string; inlineStyle: string },
  rules: readonly SimpleCssRule[],
): Record<string, string> {
  const hints: Record<string, string> = {}
  for (const rule of rules) {
    if (rule.selectors.some((s) => simpleRuleMatchesNode(node, s))) {
      Object.assign(hints, rule.styles)
    }
  }
  Object.assign(hints, parseInlineStyleHints(node.inlineStyle))
  return hints
}

function formatNodeLine(params: {
  depth: number
  selector: string
  tag: string
  roscoId: string
  idAttr: string
  classes: string[]
  hints: Record<string, string>
  text: string
}): string {
  const indent = '  '.repeat(params.depth)
  const idPart = params.idAttr ? `#${params.idAttr}` : ''
  const clsPart = params.classes.length > 0 ? `.${params.classes.slice(0, 3).join('.')}` : ''
  const roscoPart = params.roscoId ? ` [data-rosco-id="${params.roscoId}"]` : ''
  const stylePairs = Object.entries(params.hints).map(([k, v]) => `${k === 'background-color' ? 'bg' : k}:${v}`)
  const stylePart = stylePairs.length > 0 ? ` {${stylePairs.join('; ')}}` : ''
  const textPart = params.text ? ` "${params.text}"` : ''
  return `${indent}- <${params.tag}${idPart}${clsPart}>${roscoPart} path="${params.selector}"${stylePart}${textPart}`
}

function extractAttrFromRaw(attrs: string, name: string): string {
  const re = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i')
  const m = re.exec(attrs)
  return (m?.[1] ?? m?.[2] ?? m?.[3] ?? '').trim()
}

function parseHtmlTreeFallback(html: string): ParsedLightNode {
  const bodyMatch = /<body\b([^>]*)>([\s\S]*?)<\/body>/i.exec(html)
  const bodyAttrs = bodyMatch?.[1] ?? ''
  const bodyInner = bodyMatch?.[2] ?? html
  const root: ParsedLightNode = {
    tag: 'body',
    roscoId: extractAttrFromRaw(bodyAttrs, 'data-rosco-id'),
    idAttr: extractAttrFromRaw(bodyAttrs, 'id'),
    classes: extractAttrFromRaw(bodyAttrs, 'class').split(/\s+/).filter(Boolean),
    inlineStyle: extractAttrFromRaw(bodyAttrs, 'style'),
    text: '',
    children: [],
  }
  const cleaned = bodyInner.replace(/<!--[\s\S]*?-->/g, '').replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
  const stack: ParsedLightNode[] = [root]
  const tokenRe = /<(\/)?([a-zA-Z0-9-]+)([^>]*)>|([^<]+)/g
  let m: RegExpExecArray | null
  while ((m = tokenRe.exec(cleaned)) !== null) {
    if (m[4] !== undefined) {
      const txt = m[4].replace(/\s+/g, ' ').trim()
      const top = stack[stack.length - 1]
      if (txt && top && !top.text) {
        top.text = txt.slice(0, 36)
      }
      continue
    }
    const isClose = Boolean(m[1])
    const tag = (m[2] ?? '').toLowerCase()
    const attrs = m[3] ?? ''
    if (isClose) {
      for (let i = stack.length - 1; i > 0; i--) {
        if (stack[i]!.tag === tag) {
          stack.length = i
          break
        }
      }
      continue
    }
    const selfClosing = attrs.trimEnd().endsWith('/') || VOID_HTML_TAGS.has(tag)
    const node: ParsedLightNode = {
      tag,
      roscoId: extractAttrFromRaw(attrs, 'data-rosco-id'),
      idAttr: extractAttrFromRaw(attrs, 'id'),
      classes: extractAttrFromRaw(attrs, 'class').split(/\s+/).filter(Boolean),
      inlineStyle: extractAttrFromRaw(attrs, 'style'),
      text: '',
      children: [],
    }
    stack[stack.length - 1]!.children.push(node)
    if (!selfClosing) {
      stack.push(node)
    }
  }
  return root
}

export function summarizeArtboardElements(html: string | undefined): string {
  if (!html) return 'none'
  const rules = parseCompactCssRules(extractArtboardStyleSummary(html))
  const lines: string[] = []

  if (typeof DOMParser !== 'undefined') {
    try {
      const doc = new DOMParser().parseFromString(html, 'text/html')
      const body = doc.body
      if (body) {
        const walkDom = (el: Element, depth: number, selector: string) => {
          if (lines.length >= MAX_TREE_NODES || depth > MAX_TREE_DEPTH) return
          const tag = el.tagName.toLowerCase()
          if (tag === 'script' || tag === 'style') return
          const roscoId = el.getAttribute('data-rosco-id')?.trim() ?? ''
          const idAttr = el.getAttribute('id')?.trim() ?? ''
          const classes = (el.getAttribute('class') ?? '').trim().split(/\s+/).filter(Boolean)
          const inlineStyle = el.getAttribute('style') ?? ''
          let directText = ''
          for (const child of Array.from(el.childNodes)) {
            if (child.nodeType === 3 && child.textContent) {
              directText += child.textContent
            }
          }
          const text = directText.replace(/\s+/g, ' ').trim().slice(0, 36)
          const hints = resolveStyleHintsForNode({ tag, idAttr, classes, roscoId, inlineStyle }, rules)
          lines.push(formatNodeLine({ depth, selector, tag, roscoId, idAttr, classes, hints, text }))

          const tagCounts = new Map<string, number>()
          for (const child of Array.from(el.children)) {
            const ctag = child.tagName.toLowerCase()
            const nth = (tagCounts.get(ctag) ?? 0) + 1
            tagCounts.set(ctag, nth)
            if (ctag === 'script' || ctag === 'style') continue
            walkDom(child, depth + 1, `${selector} > ${ctag}:nth-of-type(${nth})`)
          }
        }
        walkDom(body, 0, 'body')
        if (lines.length > 0) return lines.join('\n')
      }
    } catch {
      /* fallback to lightweight HTML parser */
    }
  }

  const root = parseHtmlTreeFallback(html)
  const walkLight = (node: ParsedLightNode, depth: number, selector: string) => {
    if (lines.length >= MAX_TREE_NODES || depth > MAX_TREE_DEPTH) return
    const hints = resolveStyleHintsForNode(node, rules)
    lines.push(
      formatNodeLine({
        depth,
        selector,
        tag: node.tag,
        roscoId: node.roscoId,
        idAttr: node.idAttr,
        classes: node.classes,
        hints,
        text: node.text,
      }),
    )
    const tagCounts = new Map<string, number>()
    for (const child of node.children) {
      const nth = (tagCounts.get(child.tag) ?? 0) + 1
      tagCounts.set(child.tag, nth)
      walkLight(child, depth + 1, `${selector} > ${child.tag}:nth-of-type(${nth})`)
    }
  }
  walkLight(root, 0, 'body')
  return lines.length > 0 ? lines.join('\n') : 'none'
}

export function extractCompactArtboardContext(html: string | undefined, maxChars = 2400): string {
  if (!html) return ''
  const cleaned = html
    .replace(TOKEN_STYLE_RE, '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  if (!cleaned) return ''
  return cleaned.length > maxChars ? `${cleaned.slice(0, maxChars - 3)}...` : cleaned
}

let cachedMcpTools: McpToolCatalogEntry[] | null = null

export async function ensureMcpToolCatalog(): Promise<McpToolCatalogEntry[]> {
  if (cachedMcpTools) return cachedMcpTools
  try {
    const res = await api.listMcpTools()
    if (res.ok && Array.isArray(res.tools) && res.tools.length > 0) {
      cachedMcpTools = res.tools
      return cachedMcpTools
    }
  } catch {
    /* fallback to empty */
  }
  return cachedMcpTools ?? []
}

function describeSelectedSelectors(html: string | undefined, picked: string[]): string {
  if (picked.length === 0) return 'none'
  if (!html || typeof DOMParser === 'undefined') return picked.join(', ')
  try {
    const doc = new DOMParser().parseFromString(html, 'text/html')
    return picked
      .map((selector) => {
        const el = doc.querySelector(selector)
        if (!el) return selector
        const roscoId = el.getAttribute('data-rosco-id')
        const tag = el.tagName.toLowerCase()
        const text = el.textContent?.replace(/\s+/g, ' ').trim().slice(0, 40) ?? ''
        const label = text ? `<${tag} "${text}">` : `<${tag}>`
        return roscoId ? `data-rosco-id="${roscoId}" (${label}, selector: ${selector})` : `${selector} (${label})`
      })
      .join('; ')
  } catch {
    return picked.join(', ')
  }
}

export function buildSystemPrompt(
  tools: McpToolCatalogEntry[],
  options?: { conciseTurn?: boolean; targetArtifactId?: string },
): string {
  const state = useStore.getState()
  const canvas = state.canvas
  const frameId =
    options?.targetArtifactId ?? state.selectedElement?.frameId ?? state.selectedId ?? canvas?.frames[0]?.id ?? 'none'
  const frame = canvas?.frames.find((f) => f.id === frameId)
  const picked = state.selectedElement ? pickedSelectors(state) : []
  const selectedSummary = describeSelectedSelectors(frame?.html, picked)
  const tokensPreview = (canvas?.tokens ?? [])
    .slice(0, 16)
    .map((t) => `${t.name}: ${t.value}`)
    .join(', ')
  const elementsPreview = summarizeArtboardElements(frame?.html)
  const styleSummary = extractArtboardStyleSummary(frame?.html)
  const compactArtboardHtml = picked.length === 0 ? extractCompactArtboardContext(frame?.html) : ''
  const openComments = (state.comments ?? [])
    .filter((c) => !c.parentId && !c.resolvedAt)
    .slice(0, 10)
    .map((root) => {
      const replies = (state.comments ?? [])
        .filter((r) => r.parentId === root.id)
        .map((r) => `${r.from ?? 'user'}: ${r.text}`)
        .join(' | ')
      const target = root.elementId ? `${root.frameId}#${root.elementId}` : (root.frameId ?? 'canvas')
      return `[${target}] "${root.text}"${replies ? ` (replies: ${replies})` : ''}`
    })
  const toolNames =
    tools.length > 0
      ? tools.map((t) => t.name).join(', ')
      : 'read_artifact, batch_patch, patch_node, update_token, write_html, arrange_artifacts'
  const artboardsSummary =
    (canvas?.frames ?? [])
      .slice(0, 24)
      .map((f) => `${f.id} (${f.width}x${f.height} @ ${Math.round(f.x)},${Math.round(f.y)})`)
      .join(', ') || 'none'

  return [
    'You are Rosco, the unified AI Design Agent inside Rosco Studio with native access to Rosco MCP tools.',
    `Active artboard: ${frame ? `${frame.id} (${frame.width}x${frame.height})` : 'none'}.`,
    `Canvas artboards: ${artboardsSummary}.`,
    `Selected selectors: ${selectedSummary}.`,
    `Design tokens: ${tokensPreview || 'none'}.`,
    `Open comments: ${openComments.length > 0 ? openComments.join('; ') : 'none'}.`,
    'Artboard DOM tree (each node shows tag/classes, data-rosco-id if present, CSS path, and inline/stylesheet style hints):',
    elementsPreview,
    ...(styleSummary ? ['Artboard <style> rules:', styleSummary] : []),
    ...(compactArtboardHtml
      ? [
          'Active artboard HTML/CSS context (no inner element selected — inspect wrapper containers & styles before targeting body):',
          compactArtboardHtml,
        ]
      : []),
    `Available MCP tools: ${toolNames}.`,
    'Call native tools directly when inspecting or editing. You may interleave read tools (read_artifact, inspect_layout, get_computed_bounds, query_tokens, get_selection) and mutating tools (batch_patch, patch_node, update_token, write_html, arrange_artifacts, delete_artifact) across multiple steps.',
    'To rearrange or group artboards on the canvas (grid, row, column, or custom x/y positions), call arrange_artifacts directly — do not rewrite HTML.',
    'CRITICAL: To modify an existing non-empty artboard (background, colors, text, layout, or styles), ALWAYS use batch_patch or patch_node. Target elements by their exact data-rosco-id, "body", or CSS selector path (e.g. "body > div:nth-of-type(1)"). Check the DOM tree and <style> rules above so you patch the actual container that controls the surface/background instead of blindly guessing "body".',
    'After batch_patch or patch_node runs, inspect the returned "verification" snippet and any "warnings" (e.g., child container background shadowing or !important stylesheet rules). If a warning indicates your edit is shadowed or overridden, immediately call batch_patch/patch_node again to fix the shadowing element.',
    'SPEED GUARDRAIL: Do NOT call capture_screenshot for routine text, color, token, or style edits — rely on the DOM tree, <style> rules, get_computed_bounds, and post-edit verification warnings. Only call capture_screenshot when visually critiquing aesthetics, debugging complex layout overlaps, or verifying a newly created full artboard.',
    'PROGRESSIVE BUILDING (new or full-page artboards): When creating a new multi-section artboard from scratch, build it progressively piece-by-piece so the user sees each section assemble live on the canvas: Step 1: call write_html with the page shell, <style>, and initial top section (e.g. header/hero); subsequent steps: call patch_node (action: "insert_html", position: "beforeend") or batch_patch to add each remaining section (features, pricing, footer, etc.) and refine styling. For small targeted edits on existing artboards (color, text, spacing, tokens), apply a single batch_patch/update_token directly.',
    'NEVER call write_html on an existing artboard unless the user explicitly asks to replace the whole artboard from scratch. Use kebab-case CSS property names in styles (e.g. "background-color", not "backgroundColor").',
    ...(options?.conciseTurn
      ? [
          'Floating turn mode: keep your final reply concise and visual-first — a short diff summary for @canvas edits, or <= 2 short sentences for @app.',
        ]
      : []),
    'Keep artwork tokens (design-system/tokens.css) separate from studio shell UI theme overrides (.canvas/ui-theme.css).',
  ].join('\n')
}
