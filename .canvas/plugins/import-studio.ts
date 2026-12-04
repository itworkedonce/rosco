interface ImportDomNode {
  id: string
  tag: string
  children?: ImportDomNode[]
}

interface ImportArtifact {
  id: string
  name: string
  width: number
  height: number
}

interface ImportToken {
  name: string
  type: string
  value: string
}

interface ImportContext {
  artifacts: ImportArtifact[]
  domTree: Record<string, ImportDomNode[]>
  selectedNode: { frameId: string; nodeId?: string } | null
  selection: { frameId: string | null }
  tokens: ImportToken[]
}

interface ImportBridge {
  applyBatchPatch: (
    id: string,
    ops: Array<{ id: string; html?: string; styles?: Record<string, string | number | null> }>,
    intent: string,
  ) => Promise<unknown>
  updateToken: (name: string, value: string, theme?: string, intent?: string) => Promise<unknown>
  createToken: (input: { name: string; type: string; value: string; intent?: string }) => Promise<unknown>
  uploadAsset: (filename: string, mimeType: string, base64: string) => Promise<{ path: string; size: number }>
  fetchLocal: (
    url: string,
    init?: { method?: string; headers?: Record<string, string>; body?: string },
  ) => Promise<{ ok: boolean; status: number; body: string }>
  sendPatch: (patch: Record<string, unknown>) => Promise<void>
  notify: (message: string) => void
}

type ImportSource = 'picker' | 'website' | 'figma' | 'illustrator' | 'components' | 'assets'
type ImportTarget = 'new' | 'selected'

interface DiscoveredPage {
  url: string
  label: string
  pathname: string
}

interface PreviewTokenItem {
  name: string
  type: string
  value: string
  checked: boolean
}

interface StagedImport {
  source: Exclude<ImportSource, 'picker'>
  title: string
  summary: string
  fragmentHtml?: string
  fullHtml?: string
  width?: number
  height?: number
  intent: string
  tokens: PreviewTokenItem[]
}

interface WorkspaceCompInfo {
  id: string
  name: string
  signature?: string
  instances?: number
}

const ICO_TOOL =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>'
const ICO_WEB =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M3.6 9h16.8"/><path d="M3.6 15h16.8"/><path d="M12 3a14 14 0 0 1 0 18"/><path d="M12 3a14 14 0 0 0 0 18"/></svg>'
const ICO_FIGMA =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M8 3h4v6H8a3 3 0 0 1 0-6Z"/><path d="M12 3h4a3 3 0 0 1 0 6h-4V3Z"/><path d="M12 12a3 3 0 1 1 6 0 3 3 0 0 1-6 0Z"/><path d="M8 9h4v6H8a3 3 0 0 1 0-6Z"/><path d="M8 15h4v3a3 3 0 0 1-4 0 3 3 0 0 1 0-3Z"/></svg>'
const ICO_AI =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m12 19 7-7 3 3-7 7-3-3z"/><path d="m18 13-1.5-7.5L2 2l3.5 14.5L13 18l5-5z"/><circle cx="11" cy="11" r="2"/></svg>'
const ICO_COMP =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2 19 9l-7 7-7-7 7-7Z"/><path d="m5 15 7 7 7-7"/></svg>'
const ICO_ASSET =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="9.5" r="1.5"/><path d="m21 15-5-5L5 20"/></svg>'
const ICO_BACK =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m15 18-6-6 6-6"/></svg>'

let activeView: ImportSource = 'picker'
let importTarget: ImportTarget = 'new'
let statusMessage = ''
let statusTone: 'neutral' | 'ok' | 'err' = 'neutral'
let busy = false

let websiteUrl = ''
let websiteRaw = ''
let discoveredPages: DiscoveredPage[] = []
let figmaRaw = ''
let aiSvgRaw = ''
let aiExtractTokens = true
let compNameDraft = ''
let compHtmlDraft = ''
let compList: WorkspaceCompInfo[] = []
let compLoaded = false
let assetFile: { filename: string; mimeType: string; base64: string; size: number } | null = null
let assetAltDraft = ''
let staged: StagedImport | null = null

function esc(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

function sanitizeMarkup(raw: string): string {
  return raw
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<iframe\b[^>]*>[\s\S]*?<\/iframe>/gi, '')
    .replace(/<foreignObject\b[^>]*>[\s\S]*?<\/foreignObject>/gi, '')
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/javascript:/gi, '')
    .replace(/shadowrootmode/gi, 'data-stripped-shadow')
    .replace(/data-bind/gi, 'data-stripped-bind')
    .replace(/data-loop/gi, 'data-stripped-loop')
    .trim()
}

function inferTokenType(name: string, value: string): string {
  const lower = name.toLowerCase()
  if (lower.includes('color') || /^(?:#|rgb|hsl|oklch|oklab)/i.test(value.trim())) return 'color'
  if (lower.includes('radius')) return 'radius'
  if (lower.includes('space') || lower.includes('gap') || lower.includes('pad')) return 'spacing'
  if (lower.includes('font')) return 'fontFamily'
  return 'container'
}

function extractCssVarTokens(cssOrHtml: string): PreviewTokenItem[] {
  const found: PreviewTokenItem[] = []
  const seen = new Set<string>()
  const re = /(--[a-z0-9-]+)\s*:\s*([^;{}\n]+)/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(cssOrHtml)) !== null) {
    const name = m[1]!.trim()
    const value = m[2]!.trim()
    if (!seen.has(name) && value && !value.includes('{{')) {
      seen.add(name)
      found.push({ name, type: inferTokenType(name, value), value, checked: true })
    }
  }
  return found.slice(0, 60)
}

function extractSvgColorTokens(svg: string, prefix: string): PreviewTokenItem[] {
  const seen = new Set<string>()
  const out: PreviewTokenItem[] = []
  const re = /(?:fill|stroke|stop-color)\s*[:=]\s*["']?(#[0-9a-fA-F]{3,8}|rgb\([^)]+\))/gi
  let m: RegExpExecArray | null
  let idx = 1
  while ((m = re.exec(svg)) !== null) {
    const val = m[1]!.trim()
    const key = val.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ name: `--${prefix}-color-${idx}`, type: 'color', value: val, checked: true })
    idx += 1
    if (out.length >= 24) break
  }
  return out
}

function parseFigmaTokensJson(rawText: string): PreviewTokenItem[] {
  const parsed = JSON.parse(rawText) as unknown
  const out: PreviewTokenItem[] = []
  const seen = new Set<string>()

  const pushToken = (rawName: string, rawVal: unknown, explicitType?: string) => {
    if (typeof rawVal !== 'string' && typeof rawVal !== 'number') return
    const val = String(rawVal).trim()
    if (!val) return
    const clean = rawName
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, '-')
      .replace(/^-+|-+$/g, '')
    if (!clean) return
    const name = clean.startsWith('--') ? clean : `--${clean}`
    if (seen.has(name)) return
    seen.add(name)
    out.push({ name, type: explicitType || inferTokenType(name, val), value: val, checked: true })
  }

  const walk = (node: unknown, prefix: string[]) => {
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node)) {
      for (const item of node) {
        if (item && typeof item === 'object') {
          const rec = item as Record<string, unknown>
          if (typeof rec.name === 'string' && rec.value !== undefined) {
            pushToken(rec.name, rec.value, typeof rec.type === 'string' ? rec.type : undefined)
          }
        }
      }
      return
    }
    const rec = node as Record<string, unknown>
    if (rec.$value !== undefined) {
      pushToken(prefix.join('-'), rec.$value, typeof rec.$type === 'string' ? rec.$type : undefined)
      return
    }
    if (rec.value !== undefined && typeof rec.value !== 'object' && prefix.length > 0) {
      pushToken(prefix.join('-'), rec.value, typeof rec.type === 'string' ? rec.type : undefined)
      return
    }
    for (const [k, v] of Object.entries(rec)) {
      if (k.startsWith('$')) continue
      if (typeof v === 'string' || typeof v === 'number') {
        pushToken([...prefix, k].join('-'), v)
      } else {
        walk(v, [...prefix, k])
      }
    }
  }

  walk(parsed, [])
  return out.slice(0, 80)
}

function wrapFragmentDocument(title: string, innerHtml: string, extraCss = ''): string {
  const safeInner = sanitizeMarkup(innerHtml)
  return (
    `<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8" />\n<title>${esc(title)}</title>\n` +
    `<style>\n  * { box-sizing: border-box; margin: 0; }\n` +
    `  body { font-family: system-ui, -apple-system, sans-serif; padding: 24px; background: var(--color-surface, #ffffff); color: var(--color-text, #111111); }\n` +
    (extraCss ? `${extraCss}\n` : '') +
    `</style>\n</head>\n<body>\n  <section data-doop-id="import-root">${safeInner}</section>\n</body>\n</html>`
  )
}

async function syncTokensToWorkspace(
  tokens: Array<{ name: string; type?: string; value: string }>,
  existing: ImportToken[],
  bridge: ImportBridge,
  intent: string,
): Promise<number> {
  const existingSet = new Set(existing.map((t) => t.name.toLowerCase()))
  let count = 0
  for (const tok of tokens) {
    const normalizedName = tok.name.startsWith('--') ? tok.name : `--${tok.name}`
    if (existingSet.has(normalizedName.toLowerCase())) {
      await bridge.updateToken(normalizedName, tok.value, undefined, intent)
    } else {
      await bridge.createToken({
        name: normalizedName,
        type: tok.type || inferTokenType(normalizedName, tok.value),
        value: tok.value,
        intent,
      })
      existingSet.add(normalizedName.toLowerCase())
    }
    count += 1
  }
  return count
}

function resolveSelectedTarget(ctx: ImportContext): { artifactId: string; nodeId: string } | null {
  const artifactId = ctx.selectedNode?.frameId ?? ctx.selection.frameId ?? ctx.artifacts[0]?.id
  if (!artifactId) return null
  const tree = ctx.domTree[artifactId] ?? []
  const nodeId = ctx.selectedNode?.nodeId || tree[0]?.id
  if (!nodeId) return null
  return { artifactId, nodeId }
}

async function commitImportedMarkup(params: {
  name: string
  fragmentHtml: string
  fullHtml?: string
  width?: number
  height?: number
  intent: string
  ctx: ImportContext
  bridge: ImportBridge
}): Promise<void> {
  const target = resolveSelectedTarget(params.ctx)
  if (importTarget === 'selected' && target) {
    await params.bridge.applyBatchPatch(
      target.artifactId,
      [{ id: target.nodeId, html: sanitizeMarkup(params.fragmentHtml) }],
      params.intent,
    )
    return
  }
  const docHtml = params.fullHtml ?? wrapFragmentDocument(params.name, params.fragmentHtml)
  await params.bridge.sendPatch({
    type: 'create-frame',
    name: params.name,
    html: docHtml,
    width: params.width ?? 960,
    height: params.height ?? 640,
  })
}

function renderStagedPreview(): string {
  if (!staged) return ''
  const tokenChecks = staged.tokens
    .map(
      (tok, idx) =>
        `<label class="doop-check-row">` +
        `<input type="checkbox" data-imp-tok-idx="${idx}" ${tok.checked ? 'checked' : ''} />` +
        `<span class="doop-mono" style="font-size:10px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1">${esc(tok.name)}</span>` +
        `<span class="doop-badge">${esc(tok.value)}</span>` +
        `</label>`,
    )
    .join('')

  return (
    `<div class="doop-section">` +
    `<div class="doop-section-hd"><span class="doop-section-title">Preview · ${esc(staged.title)}</span><span class="doop-badge doop-badge-brand">${staged.tokens.filter((t) => t.checked).length} token(s)</span></div>` +
    `<span class="doop-muted">${esc(staged.summary)}</span>` +
    (tokenChecks ? `<div class="doop-preview-box">${tokenChecks}</div>` : '') +
    `<div class="doop-row" style="justify-content:flex-end">` +
    `<button id="imp-clear-stage" type="button" class="doop-btn doop-btn-sm">Discard</button>` +
    `<button id="imp-commit-stage" type="button" class="doop-btn doop-btn-primary doop-btn-sm" ${busy ? 'disabled' : ''}>Commit Import</button>` +
    `</div>` +
    `</div>`
  )
}

const SOURCE_CARDS: ReadonlyArray<{
  kind: Exclude<ImportSource, 'picker'>
  title: string
  desc: string
  icon: string
}> = [
  {
    kind: 'website',
    title: 'Website & Pages',
    desc: 'Fetch URL, discover links, or paste DOOP_CAPTURE_V1',
    icon: ICO_WEB,
  },
  { kind: 'figma', title: 'Figma Design / Tokens', desc: 'Paste SVG/HTML selection or Tokens JSON', icon: ICO_FIGMA },
  {
    kind: 'illustrator',
    title: 'Illustrator (.svg / .ai)',
    desc: 'Vector artwork + extract color tokens',
    icon: ICO_AI,
  },
  {
    kind: 'components',
    title: 'Components & HTML5',
    desc: 'Insert library components or flat HTML5 cards',
    icon: ICO_COMP,
  },
  {
    kind: 'assets',
    title: 'Image & SVG Assets',
    desc: 'Upload local PNG, JPG, WebP, or SVG to assets/',
    icon: ICO_ASSET,
  },
]

const plugin = {
  id: 'import-studio',
  name: 'Import Studio',
  version: '2.0.0',
  contractVersion: '1.0' as const,
  category: 'studio' as const,
  zone: 'top-bar' as const,
  iconSvg: ICO_TOOL,
  description: 'Multi-source importer with discovery, structured previews, atomic batch patch & token undo.',
  tools: [{ id: 'open-import-studio', label: 'Import Studio', iconSvg: ICO_TOOL, shortcut: 'I' }],
  onToolActivate() {
    if (activeView !== 'picker') return
    statusMessage = ''
  },
  panel(ctx: ImportContext) {
    const selectedTarget = resolveSelectedTarget(ctx)
    const targetBadge =
      importTarget === 'selected' && selectedTarget
        ? `${selectedTarget.artifactId}#${selectedTarget.nodeId}`
        : 'New artboard'

    const statusBadge = statusMessage
      ? `<div class="doop-row"><span class="doop-badge ${
          statusTone === 'ok' ? 'doop-badge-success' : statusTone === 'err' ? 'doop-badge-warn' : ''
        }" style="white-space:normal">${esc(statusMessage)}</span></div>`
      : ''

    if (activeView === 'picker') {
      const cards = SOURCE_CARDS.map(
        (c) =>
          `<button type="button" class="doop-source-row" data-imp-open="${c.kind}">` +
          `<span class="doop-source-icon"><span class="doop-ico">${c.icon}</span></span>` +
          `<span class="doop-source-meta"><span class="doop-source-title">${c.title}</span>` +
          `<span class="doop-source-desc">${c.desc}</span></span>` +
          `</button>`,
      ).join('')

      return {
        title: 'Import Studio',
        html:
          `<div class="doop-stack">` +
          `<div class="doop-row-between"><span class="doop-section-title">Choose Import Source</span><span class="doop-badge">${esc(targetBadge)}</span></div>` +
          `<div class="doop-source-list">${cards}</div>` +
          statusBadge +
          `</div>`,
      }
    }

    const activeCard = SOURCE_CARDS.find((c) => c.kind === activeView)!
    const targetBtns =
      `<div class="doop-seg" style="width:100%">` +
      `<button type="button" class="doop-seg-btn" data-active="${importTarget === 'new' ? 'true' : 'false'}" data-imp-target="new">New Artboard</button>` +
      `<button type="button" class="doop-seg-btn" data-active="${importTarget === 'selected' ? 'true' : 'false'}" data-imp-target="selected" ${selectedTarget ? '' : 'disabled'}>Patch Selected</button>` +
      `</div>`

    let bodyHtml = ''
    if (activeView === 'website') {
      const pageRows = discoveredPages
        .map(
          (pg) =>
            `<div class="doop-row-between" style="gap:6px;padding:3px 0;border-bottom:1px solid var(--line-soft)">` +
            `<span style="min-width:0;flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11px" title="${esc(pg.url)}">${esc(pg.label)} <span class="doop-muted">${esc(pg.pathname)}</span></span>` +
            `<button type="button" class="doop-btn doop-btn-sm" data-imp-pick-url="${esc(pg.url)}">Stage</button>` +
            `</div>`,
        )
        .join('')

      bodyHtml =
        `<div class="doop-section">` +
        `<div class="doop-section-hd"><span class="doop-section-title">Website URL</span><span class="doop-badge">${esc(targetBadge)}</span></div>` +
        `<div class="doop-row">` +
        `<input id="imp-url" type="url" class="doop-input" value="${esc(websiteUrl)}" placeholder="https://example.com" style="flex:1" />` +
        `<button id="imp-discover-url" type="button" class="doop-btn doop-btn-sm" ${busy ? 'disabled' : ''}>Discover</button>` +
        `<button id="imp-fetch-url" type="button" class="doop-btn doop-btn-primary doop-btn-sm" ${busy ? 'disabled' : ''}>Stage</button>` +
        `</div>` +
        (discoveredPages.length > 0 ? `<div class="doop-preview-box">${pageRows}</div>` : '') +
        `</div>` +
        `<div class="doop-section">` +
        `<div class="doop-section-hd"><span class="doop-section-title">Paste HTML / DOOP_CAPTURE_V1</span></div>` +
        `<textarea id="imp-web-raw" class="doop-textarea" rows="3" placeholder="Paste raw HTML or DOOP_CAPTURE_V1 payload...">${esc(websiteRaw)}</textarea>` +
        `<div class="doop-row" style="justify-content:flex-end">` +
        `<button id="imp-web-stage" type="button" class="doop-btn doop-btn-sm" ${busy ? 'disabled' : ''}>Preview Markup</button>` +
        `</div>` +
        `</div>`
    } else if (activeView === 'figma') {
      bodyHtml =
        `<div class="doop-section">` +
        `<div class="doop-section-hd"><span class="doop-section-title">Figma SVG, HTML, or Tokens JSON</span><span class="doop-badge">${esc(targetBadge)}</span></div>` +
        `<textarea id="imp-figma-input" class="doop-textarea" rows="4" placeholder="Paste copied Figma SVG/HTML or Design Tokens JSON...">${esc(figmaRaw)}</textarea>` +
        `<div class="doop-row-between">` +
        `<span class="doop-muted">Preview tokens &amp; markup before committing</span>` +
        `<button id="imp-figma-preview" type="button" class="doop-btn doop-btn-primary doop-btn-sm" ${busy ? 'disabled' : ''}>Preview Figma</button>` +
        `</div>` +
        `</div>`
    } else if (activeView === 'illustrator') {
      bodyHtml =
        `<div class="doop-section">` +
        `<div class="doop-section-hd"><span class="doop-section-title">Illustrator (.svg / .ai)</span><span class="doop-badge">${esc(targetBadge)}</span></div>` +
        `<input id="imp-ai-file" type="file" accept=".svg,.ai,image/svg+xml" class="doop-input" style="padding:3px 6px" />` +
        `<textarea id="imp-ai-svg" class="doop-textarea" rows="3" placeholder="Or paste SVG markup from Illustrator...">${esc(aiSvgRaw)}</textarea>` +
        `<div class="doop-row-between">` +
        `<label class="doop-check-row"><input id="imp-ai-tokens" type="checkbox" ${aiExtractTokens ? 'checked' : ''} /> Extract color tokens</label>` +
        `<button id="imp-ai-preview" type="button" class="doop-btn doop-btn-primary doop-btn-sm" ${busy ? 'disabled' : ''}>Preview SVG</button>` +
        `</div>` +
        `</div>`
    } else if (activeView === 'components') {
      const compRows = compList
        .map(
          (c) =>
            `<div class="doop-row-between" style="padding:3px 0;border-bottom:1px solid var(--line-soft)">` +
            `<span style="font-size:11px;font-weight:500">${esc(c.name)} <span class="doop-muted">(${c.instances ?? 0})</span></span>` +
            `<button type="button" class="doop-btn doop-btn-sm" data-imp-comp-id="${esc(c.id)}">Insert</button>` +
            `</div>`,
        )
        .join('')

      bodyHtml =
        `<div class="doop-section">` +
        `<div class="doop-section-hd"><span class="doop-section-title">Workspace Components</span><button id="imp-comp-refresh" type="button" class="doop-btn doop-btn-sm">Refresh</button></div>` +
        (compLoaded
          ? compRows || `<span class="doop-muted">No components defined in workspace yet.</span>`
          : `<span class="doop-muted">Loading library…</span>`) +
        `</div>` +
        `<div class="doop-section">` +
        `<div class="doop-section-hd"><span class="doop-section-title">Flat HTML5 Component</span></div>` +
        `<input id="imp-comp-name" type="text" class="doop-input" value="${esc(compNameDraft)}" placeholder="component-name" />` +
        `<textarea id="imp-comp-html" class="doop-textarea" rows="3" placeholder="Paste clean HTML5 component markup...">${esc(compHtmlDraft)}</textarea>` +
        `<div class="doop-row" style="justify-content:flex-end">` +
        `<button id="imp-comp-stage" type="button" class="doop-btn doop-btn-primary doop-btn-sm" ${busy ? 'disabled' : ''}>Stage Component</button>` +
        `</div>` +
        `</div>`
    } else {
      bodyHtml =
        `<div class="doop-section">` +
        `<div class="doop-section-hd"><span class="doop-section-title">Image or SVG File</span><span class="doop-badge">${esc(targetBadge)}</span></div>` +
        `<input id="imp-asset-file" type="file" accept=".png,.jpg,.jpeg,.webp,.gif,.svg,image/*" class="doop-input" style="padding:3px 6px" />` +
        `<input id="imp-asset-alt" type="text" class="doop-input" value="${esc(assetAltDraft)}" placeholder="Alt description (for accessibility)" />` +
        `<div class="doop-row-between">` +
        `<span class="doop-muted">${assetFile ? `${esc(assetFile.filename)} (${Math.round(assetFile.size / 1024)} KB)` : 'Select an image file'}</span>` +
        `<button id="imp-asset-upload" type="button" class="doop-btn doop-btn-primary doop-btn-sm" ${busy || !assetFile ? 'disabled' : ''}>Upload &amp; Place</button>` +
        `</div>` +
        `</div>`
    }

    return {
      title: 'Import Studio',
      html:
        `<div class="doop-stack">` +
        `<div class="doop-row-between">` +
        `<button id="imp-back" type="button" class="doop-back-btn"><span class="doop-ico">${ICO_BACK}</span><span>Sources</span></button>` +
        `<span class="doop-row" style="gap:5px;font-weight:600;font-size:11.5px"><span class="doop-ico">${activeCard.icon}</span>${activeCard.title}</span>` +
        `</div>` +
        targetBtns +
        bodyHtml +
        renderStagedPreview() +
        statusBadge +
        `</div>`,
    }
  },
  hydrate(root: HTMLElement, ctx: ImportContext, bridge: ImportBridge) {
    const rerender = () => {
      const next = plugin.panel(ctx)
      root.innerHTML = next.html
      plugin.hydrate(root, ctx, bridge)
    }

    const setResult = (msg: string, tone: 'neutral' | 'ok' | 'err') => {
      busy = false
      statusMessage = msg
      statusTone = tone
      bridge.notify(msg)
      rerender()
    }

    root.querySelectorAll('[data-imp-open]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.getAttribute('data-imp-open') as ImportSource | null
        if (next) {
          activeView = next
          staged = null
          statusMessage = ''
          rerender()
        }
      })
    })

    root.querySelector('#imp-back')?.addEventListener('click', () => {
      activeView = 'picker'
      staged = null
      statusMessage = ''
      rerender()
    })

    root.querySelectorAll('[data-imp-target]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.getAttribute('data-imp-target') as ImportTarget | null
        if (next && next !== importTarget) {
          importTarget = next
          rerender()
        }
      })
    })

    const urlInput = root.querySelector('#imp-url') as HTMLInputElement | null
    urlInput?.addEventListener('input', () => {
      websiteUrl = urlInput.value
    })
    const webRawInput = root.querySelector('#imp-web-raw') as HTMLTextAreaElement | null
    webRawInput?.addEventListener('input', () => {
      websiteRaw = webRawInput.value
    })
    const figmaInput = root.querySelector('#imp-figma-input') as HTMLTextAreaElement | null
    figmaInput?.addEventListener('input', () => {
      figmaRaw = figmaInput.value
    })
    const aiTextarea = root.querySelector('#imp-ai-svg') as HTMLTextAreaElement | null
    aiTextarea?.addEventListener('input', () => {
      aiSvgRaw = aiTextarea.value
    })
    const aiTokensBox = root.querySelector('#imp-ai-tokens') as HTMLInputElement | null
    aiTokensBox?.addEventListener('change', () => {
      aiExtractTokens = aiTokensBox.checked
    })
    const compNameInput = root.querySelector('#imp-comp-name') as HTMLInputElement | null
    compNameInput?.addEventListener('input', () => {
      compNameDraft = compNameInput.value
    })
    const compHtmlInput = root.querySelector('#imp-comp-html') as HTMLTextAreaElement | null
    compHtmlInput?.addEventListener('input', () => {
      compHtmlDraft = compHtmlInput.value
    })
    const assetAltInput = root.querySelector('#imp-asset-alt') as HTMLInputElement | null
    assetAltInput?.addEventListener('input', () => {
      assetAltDraft = assetAltInput.value
    })

    const stageWebsiteUrl = async (targetUrl: string) => {
      if (!targetUrl.trim()) return
      busy = true
      statusMessage = `Fetching ${targetUrl}…`
      statusTone = 'neutral'
      rerender()
      try {
        const res = await bridge.fetchLocal('/api/imports/fetch-url', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url: targetUrl.trim() }),
        })
        const parsed = JSON.parse(res.body) as {
          ok: boolean
          title?: string
          styles?: string
          tokens?: Array<{ name: string; value: string }>
          bodyHtml?: string
          error?: string
        }
        if (!res.ok || !parsed.ok) throw new Error(parsed.error || `HTTP ${res.status}`)
        const title = parsed.title || 'website-import'
        const bodyHtml = parsed.bodyHtml || '<p>Imported empty page.</p>'
        const toks: PreviewTokenItem[] = (parsed.tokens ?? []).map((t) => ({
          name: t.name,
          type: inferTokenType(t.name, t.value),
          value: t.value,
          checked: true,
        }))
        staged = {
          source: 'website',
          title,
          summary: `Fetched ${targetUrl.trim()} · ${bodyHtml.length} chars HTML`,
          fragmentHtml: bodyHtml,
          fullHtml: wrapFragmentDocument(title, bodyHtml, parsed.styles || ''),
          intent: `Import website ${title}`,
          tokens: toks,
        }
        busy = false
        statusMessage = `Staged "${title}" — review tokens & click Commit Import.`
        statusTone = 'ok'
        rerender()
      } catch (err) {
        setResult(err instanceof Error ? err.message : 'Website fetch failed', 'err')
      }
    }

    root.querySelector('#imp-discover-url')?.addEventListener('click', () => {
      const targetUrl = websiteUrl.trim()
      if (!targetUrl) return
      busy = true
      statusMessage = 'Discovering site routes…'
      statusTone = 'neutral'
      rerender()
      void bridge
        .fetchLocal('/api/imports/discover', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url: targetUrl }),
        })
        .then((res) => {
          const parsed = JSON.parse(res.body) as { ok: boolean; pages?: DiscoveredPage[]; error?: string }
          if (!res.ok || !parsed.ok) throw new Error(parsed.error || `HTTP ${res.status}`)
          discoveredPages = Array.isArray(parsed.pages) ? parsed.pages : []
          setResult(`Discovered ${discoveredPages.length} route(s).`, 'ok')
        })
        .catch((err: unknown) => {
          setResult(err instanceof Error ? err.message : 'Discovery failed', 'err')
        })
    })

    root.querySelector('#imp-fetch-url')?.addEventListener('click', () => {
      void stageWebsiteUrl(websiteUrl)
    })

    root.querySelectorAll('[data-imp-pick-url]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const picked = btn.getAttribute('data-imp-pick-url')
        if (!picked) return
        websiteUrl = picked
        void stageWebsiteUrl(picked)
      })
    })

    root.querySelector('#imp-web-stage')?.addEventListener('click', () => {
      const raw = websiteRaw.trim()
      if (!raw) return
      try {
        let name = 'pasted-web'
        let fragmentHtml = raw
        let width = 960
        let height = 640
        if (raw.startsWith('DOOP_CAPTURE_V1\n')) {
          const cap = JSON.parse(raw.slice('DOOP_CAPTURE_V1\n'.length)) as {
            name?: string
            html?: string
            width?: number
            height?: number
          }
          name = cap.name || name
          fragmentHtml = cap.html || ''
          width = typeof cap.width === 'number' ? cap.width : width
          height = typeof cap.height === 'number' ? cap.height : height
        }
        const tokens = extractCssVarTokens(fragmentHtml)
        staged = {
          source: 'website',
          title: name,
          summary: `Pasted markup (${width}×${height}) · ${fragmentHtml.length} chars`,
          fragmentHtml,
          width,
          height,
          intent: `Import web markup ${name}`,
          tokens,
        }
        statusMessage = `Preview ready for "${name}".`
        statusTone = 'ok'
        rerender()
      } catch (err) {
        setResult(err instanceof Error ? err.message : 'Invalid capture payload', 'err')
      }
    })

    root.querySelector('#imp-figma-preview')?.addEventListener('click', () => {
      const raw = figmaRaw.trim()
      if (!raw) return
      try {
        if (raw.startsWith('{') || raw.startsWith('[')) {
          const tokens = parseFigmaTokensJson(raw)
          if (tokens.length === 0) throw new Error('No Figma tokens found in JSON.')
          staged = {
            source: 'figma',
            title: 'Figma Design Tokens',
            summary: `Parsed ${tokens.length} Figma token(s) to sync into tokens.css`,
            intent: 'Import Figma design tokens',
            tokens,
          }
        } else {
          const clean = sanitizeMarkup(raw)
          const tokens = extractSvgColorTokens(clean, 'figma')
          staged = {
            source: 'figma',
            title: 'figma-import',
            summary: `Sanitized Figma selection (${clean.length} chars)`,
            fragmentHtml: `<div data-doop-id="figma-art" style="display:grid;place-items:center;padding:16px">${clean}</div>`,
            intent: 'Import Figma selection',
            tokens,
          }
        }
        statusMessage = 'Figma preview staged.'
        statusTone = 'ok'
        rerender()
      } catch (err) {
        setResult(err instanceof Error ? err.message : 'Figma parse failed', 'err')
      }
    })

    const aiFileInput = root.querySelector('#imp-ai-file') as HTMLInputElement | null
    aiFileInput?.addEventListener('change', () => {
      const file = aiFileInput.files?.[0]
      if (!file) return
      void file.text().then((text) => {
        aiSvgRaw = text
        if (aiTextarea) aiTextarea.value = text
      })
    })

    root.querySelector('#imp-ai-preview')?.addEventListener('click', () => {
      const raw = aiSvgRaw.trim()
      if (!raw) return
      const svgMatch = /<svg\b[\s\S]*<\/svg>/i.exec(raw)
      const cleanSvg = sanitizeMarkup(svgMatch ? svgMatch[0] : raw)
      if (!/<svg\b/i.test(cleanSvg)) {
        setResult('Expected SVG markup (export SVG or PDF-compatible .ai containing SVG).', 'err')
        return
      }
      const tokens = aiExtractTokens ? extractSvgColorTokens(cleanSvg, 'ai') : []
      staged = {
        source: 'illustrator',
        title: 'illustrator-vector',
        summary: `Sanitized SVG (${cleanSvg.length} chars)`,
        fragmentHtml: `<figure data-doop-id="ai-vector" style="display:grid;place-items:center;padding:16px">${cleanSvg}</figure>`,
        intent: 'Import Illustrator vector SVG',
        tokens,
      }
      statusMessage = 'Illustrator SVG preview staged.'
      statusTone = 'ok'
      rerender()
    })

    const loadComponents = async () => {
      try {
        const res = await bridge.fetchLocal('/api/canvases/default/components')
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const parsed = JSON.parse(res.body) as WorkspaceCompInfo[]
        compList = Array.isArray(parsed) ? parsed : []
        compLoaded = true
      } catch (err) {
        statusMessage = err instanceof Error ? err.message : 'Failed to load components'
        statusTone = 'err'
      } finally {
        rerender()
      }
    }

    if (activeView === 'components' && !compLoaded) {
      void loadComponents()
    }

    root.querySelector('#imp-comp-refresh')?.addEventListener('click', () => {
      void loadComponents()
    })

    root.querySelectorAll('[data-imp-comp-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const compId = btn.getAttribute('data-imp-comp-id')
        if (!compId) return
        busy = true
        rerender()
        void (async () => {
          const tagHtml = `<doop-use data-doop-id="imp-${esc(compId)}" component="${esc(compId)}"></doop-use>`
          await commitImportedMarkup({
            name: `comp-${compId}`,
            fragmentHtml: tagHtml,
            intent: `Insert component ${compId}`,
            ctx,
            bridge,
          })
          setResult(`Inserted component "${compId}"`, 'ok')
        })().catch((err: unknown) => {
          setResult(err instanceof Error ? err.message : 'Component insert failed', 'err')
        })
      })
    })

    root.querySelector('#imp-comp-stage')?.addEventListener('click', () => {
      const clean = sanitizeMarkup(compHtmlDraft)
      if (!clean) return
      const name = compNameDraft.trim() || 'custom-component'
      const tokens = extractCssVarTokens(clean)
      staged = {
        source: 'components',
        title: name,
        summary: `Flat HTML5 component (${clean.length} chars)`,
        fragmentHtml: `<div data-doop-id="${esc(name.replace(/[^a-z0-9-]+/gi, '-').toLowerCase())}">${clean}</div>`,
        intent: `Import component ${name}`,
        tokens,
      }
      statusMessage = `Staged "${name}" — click Commit Import.`
      statusTone = 'ok'
      rerender()
    })

    const assetInput = root.querySelector('#imp-asset-file') as HTMLInputElement | null
    assetInput?.addEventListener('change', () => {
      const file = assetInput.files?.[0]
      if (!file) return
      const reader = new FileReader()
      reader.onload = () => {
        const dataUrl = typeof reader.result === 'string' ? reader.result : ''
        const comma = dataUrl.indexOf(',')
        const base64 = comma >= 0 ? dataUrl.slice(comma + 1) : ''
        assetFile = {
          filename: file.name,
          mimeType: file.type || 'image/png',
          base64,
          size: file.size,
        }
        rerender()
      }
      reader.readAsDataURL(file)
    })

    root.querySelector('#imp-asset-upload')?.addEventListener('click', () => {
      if (!assetFile) return
      const file = assetFile
      busy = true
      statusMessage = `Uploading ${file.filename}…`
      statusTone = 'neutral'
      rerender()
      void (async () => {
        const uploaded = await bridge.uploadAsset(file.filename, file.mimeType, file.base64)
        const alt = assetAltDraft.trim() || file.filename.replace(/\.[^.]+$/, '')
        await commitImportedMarkup({
          name: file.filename.replace(/\.[^.]+$/, ''),
          fragmentHtml: `<img data-doop-id="imported-asset" src="${esc(uploaded.path)}" alt="${esc(alt)}" style="max-width:100%;display:block" />`,
          intent: `Upload asset ${file.filename}`,
          ctx,
          bridge,
        })
        assetFile = null
        setResult(`Uploaded to ${uploaded.path}`, 'ok')
      })().catch((err: unknown) => {
        setResult(err instanceof Error ? err.message : 'Asset upload failed', 'err')
      })
    })

    root.querySelectorAll('[data-imp-tok-idx]').forEach((el) => {
      el.addEventListener('change', () => {
        if (!staged) return
        const idx = Number(el.getAttribute('data-imp-tok-idx'))
        const item = staged.tokens[idx]
        if (item) {
          item.checked = (el as HTMLInputElement).checked
        }
      })
    })

    root.querySelector('#imp-clear-stage')?.addEventListener('click', () => {
      staged = null
      statusMessage = ''
      rerender()
    })

    root.querySelector('#imp-commit-stage')?.addEventListener('click', () => {
      if (!staged) return
      const current = staged
      busy = true
      rerender()
      void (async () => {
        const selectedTokens = current.tokens.filter((t) => t.checked)
        const synced = await syncTokensToWorkspace(selectedTokens, ctx.tokens, bridge, current.intent)
        if (current.fragmentHtml !== undefined) {
          await commitImportedMarkup({
            name: current.title,
            fragmentHtml: current.fragmentHtml,
            fullHtml: current.fullHtml,
            width: current.width,
            height: current.height,
            intent: current.intent,
            ctx,
            bridge,
          })
        }
        staged = null
        setResult(`Committed "${current.title}" (${synced} token(s) synced)`, 'ok')
      })().catch((err: unknown) => {
        setResult(err instanceof Error ? err.message : 'Commit failed', 'err')
      })
    })
  },
}

export default plugin
