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
  updateToken: (name: string, value: string, theme?: string) => Promise<unknown>
  createToken: (input: { name: string; type: string; value: string; intent?: string }) => Promise<unknown>
  fetchLocal: (
    url: string,
    init?: { method?: string; headers?: Record<string, string>; body?: string },
  ) => Promise<{ ok: boolean; status: number; body: string }>
  sendPatch: (patch: Record<string, unknown>) => Promise<void>
  notify: (message: string) => void
}

type ImportTab = 'website' | 'figma' | 'illustrator'
type ImportTarget = 'new' | 'selected'

let activeTab: ImportTab = 'website'
let importTarget: ImportTarget = 'new'
let statusMessage = ''
let statusTone: 'neutral' | 'ok' | 'err' = 'neutral'
let busy = false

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

function extractCssVarTokens(cssOrHtml: string): Array<{ name: string; value: string }> {
  const found: Array<{ name: string; value: string }> = []
  const seen = new Set<string>()
  const re = /(--[a-z0-9-]+)\s*:\s*([^;{}\n]+)/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(cssOrHtml)) !== null) {
    const name = m[1]!.trim()
    const value = m[2]!.trim()
    if (!seen.has(name) && value && !value.includes('{{')) {
      seen.add(name)
      found.push({ name, value })
    }
  }
  return found.slice(0, 60)
}

function extractSvgColorTokens(svg: string, prefix: string): Array<{ name: string; value: string }> {
  const seen = new Set<string>()
  const out: Array<{ name: string; value: string }> = []
  const re = /(?:fill|stroke|stop-color)\s*[:=]\s*["']?(#[0-9a-fA-F]{3,8}|rgb\([^)]+\))/gi
  let m: RegExpExecArray | null
  let idx = 1
  while ((m = re.exec(svg)) !== null) {
    const val = m[1]!.trim()
    const key = val.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ name: `--${prefix}-color-${idx}`, value: val })
    idx += 1
    if (out.length >= 24) break
  }
  return out
}

function parseFigmaTokensJson(rawText: string): Array<{ name: string; type: string; value: string }> {
  const parsed = JSON.parse(rawText) as unknown
  const out: Array<{ name: string; type: string; value: string }> = []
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
    out.push({ name, type: explicitType || inferTokenType(name, val), value: val })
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
      await bridge.updateToken(normalizedName, tok.value)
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

const plugin = {
  id: 'import-studio',
  name: 'Import Studio',
  version: '1.0.0',
  contractVersion: '1.0' as const,
  category: 'studio' as const,
  zone: 'top-bar' as const,
  description: 'Import Websites, Figma SVG/HTML or Tokens JSON, and Illustrator SVG/AI files into artboards.',
  panel(ctx: ImportContext) {
    const selectedTarget = resolveSelectedTarget(ctx)
    const targetBadge =
      importTarget === 'selected' && selectedTarget
        ? `${selectedTarget.artifactId}#${selectedTarget.nodeId}`
        : 'New artboard'

    const tabBtns = (
      [
        ['website', 'Website'],
        ['figma', 'Figma'],
        ['illustrator', 'Illustrator'],
      ] as const
    )
      .map(
        ([id, label]) =>
          `<button type="button" class="doop-seg-btn" data-active="${activeTab === id ? 'true' : 'false'}" data-imp-tab="${id}">${label}</button>`,
      )
      .join('')

    const targetBtns =
      `<div class="doop-seg" style="width:100%">` +
      `<button type="button" class="doop-seg-btn" data-active="${importTarget === 'new' ? 'true' : 'false'}" data-imp-target="new">New Artboard</button>` +
      `<button type="button" class="doop-seg-btn" data-active="${importTarget === 'selected' ? 'true' : 'false'}" data-imp-target="selected" ${selectedTarget ? '' : 'disabled'}>Patch Selected</button>` +
      `</div>`

    let bodyHtml = ''
    if (activeTab === 'website') {
      bodyHtml =
        `<div class="doop-section">` +
        `<div class="doop-section-hd"><span class="doop-section-title">Fetch Website URL</span><span class="doop-badge">${esc(targetBadge)}</span></div>` +
        `<div class="doop-row">` +
        `<input id="imp-url" type="url" class="doop-input" placeholder="https://example.com" style="flex:1" />` +
        `<button id="imp-fetch-url" type="button" class="doop-btn doop-btn-primary doop-btn-sm" ${busy ? 'disabled' : ''}>Fetch</button>` +
        `</div>` +
        `</div>` +
        `<div class="doop-section">` +
        `<div class="doop-section-hd"><span class="doop-section-title">Or Paste HTML / DOOP_CAPTURE_V1</span></div>` +
        `<textarea id="imp-web-raw" class="doop-textarea" rows="3" placeholder="Paste raw HTML or DOOP_CAPTURE_V1 payload..."></textarea>` +
        `<div class="doop-row" style="margin-top:6px;justify-content:flex-end">` +
        `<button id="imp-web-paste" type="button" class="doop-btn doop-btn-sm" ${busy ? 'disabled' : ''}>Import Markup</button>` +
        `</div>` +
        `</div>`
    } else if (activeTab === 'figma') {
      bodyHtml =
        `<div class="doop-section">` +
        `<div class="doop-section-hd"><span class="doop-section-title">Paste Figma SVG, HTML, or Tokens JSON</span><span class="doop-badge">${esc(targetBadge)}</span></div>` +
        `<textarea id="imp-figma-input" class="doop-textarea" rows="5" placeholder='Paste copied Figma SVG/HTML or Design Tokens JSON...'></textarea>` +
        `<div class="doop-row-between" style="margin-top:6px">` +
        `<span class="doop-muted">Auto-detects SVG/HTML vs Tokens JSON</span>` +
        `<button id="imp-figma-run" type="button" class="doop-btn doop-btn-primary doop-btn-sm" ${busy ? 'disabled' : ''}>Import Figma</button>` +
        `</div>` +
        `</div>`
    } else {
      bodyHtml =
        `<div class="doop-section">` +
        `<div class="doop-section-hd"><span class="doop-section-title">Illustrator (.svg / .ai)</span><span class="doop-badge">${esc(targetBadge)}</span></div>` +
        `<input id="imp-ai-file" type="file" accept=".svg,.ai,image/svg+xml" class="doop-input" style="padding:3px 6px" />` +
        `<textarea id="imp-ai-svg" class="doop-textarea" rows="4" style="margin-top:6px" placeholder="Or paste SVG markup from Illustrator..."></textarea>` +
        `<div class="doop-row-between" style="margin-top:6px">` +
        `<label class="doop-row" style="font-size:11px;cursor:pointer"><input id="imp-ai-tokens" type="checkbox" checked /> Extract color tokens</label>` +
        `<button id="imp-ai-run" type="button" class="doop-btn doop-btn-primary doop-btn-sm" ${busy ? 'disabled' : ''}>Import SVG</button>` +
        `</div>` +
        `</div>`
    }

    const statusBadge = statusMessage
      ? `<div class="doop-row"><span class="doop-badge ${
          statusTone === 'ok' ? 'doop-badge-success' : statusTone === 'err' ? 'doop-badge-warn' : ''
        }" style="white-space:normal">${esc(statusMessage)}</span></div>`
      : ''

    return {
      title: 'Import Studio',
      html:
        `<div class="doop-stack">` +
        `<div class="doop-seg" style="width:100%">${tabBtns}</div>` +
        targetBtns +
        bodyHtml +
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

    root.querySelectorAll('[data-imp-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.getAttribute('data-imp-tab') as ImportTab | null
        if (next && next !== activeTab) {
          activeTab = next
          statusMessage = ''
          rerender()
        }
      })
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

    const setResult = (msg: string, tone: 'neutral' | 'ok' | 'err') => {
      busy = false
      statusMessage = msg
      statusTone = tone
      bridge.notify(msg)
      rerender()
    }

    root.querySelector('#imp-fetch-url')?.addEventListener('click', () => {
      const urlInput = root.querySelector('#imp-url') as HTMLInputElement | null
      const url = urlInput?.value.trim() ?? ''
      if (!url) return
      busy = true
      statusMessage = 'Fetching website…'
      statusTone = 'neutral'
      rerender()

      void bridge
        .fetchLocal('/api/imports/fetch-url', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url }),
        })
        .then(async (res) => {
          const parsed = JSON.parse(res.body) as {
            ok: boolean
            title?: string
            styles?: string
            tokens?: Array<{ name: string; value: string }>
            bodyHtml?: string
            error?: string
          }
          if (!res.ok || !parsed.ok) {
            throw new Error(parsed.error || `HTTP ${res.status}`)
          }
          const syncedTokens = await syncTokensToWorkspace(
            parsed.tokens ?? [],
            ctx.tokens,
            bridge,
            `Import website tokens from ${url}`,
          )
          const title = parsed.title || 'website-import'
          const bodyHtml = parsed.bodyHtml || '<p>Imported empty page.</p>'
          await commitImportedMarkup({
            name: title,
            fragmentHtml: bodyHtml,
            fullHtml: wrapFragmentDocument(title, bodyHtml, parsed.styles || ''),
            intent: `Import website ${title}`,
            ctx,
            bridge,
          })
          setResult(`Imported "${title}" (${syncedTokens} token(s))`, 'ok')
        })
        .catch((err: unknown) => {
          setResult(err instanceof Error ? err.message : 'Website import failed', 'err')
        })
    })

    root.querySelector('#imp-web-paste')?.addEventListener('click', () => {
      const raw = (root.querySelector('#imp-web-raw') as HTMLTextAreaElement | null)?.value.trim() ?? ''
      if (!raw) return
      busy = true
      rerender()

      void (async () => {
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
        const synced = await syncTokensToWorkspace(tokens, ctx.tokens, bridge, `Import web markup tokens`)
        await commitImportedMarkup({
          name,
          fragmentHtml,
          width,
          height,
          intent: `Import web markup into ${name}`,
          ctx,
          bridge,
        })
        setResult(`Imported "${name}" (${synced} token(s))`, 'ok')
      })().catch((err: unknown) => {
        setResult(err instanceof Error ? err.message : 'Markup import failed', 'err')
      })
    })

    root.querySelector('#imp-figma-run')?.addEventListener('click', () => {
      const raw = (root.querySelector('#imp-figma-input') as HTMLTextAreaElement | null)?.value.trim() ?? ''
      if (!raw) return
      busy = true
      rerender()

      void (async () => {
        if (raw.startsWith('{') || raw.startsWith('[')) {
          const tokens = parseFigmaTokensJson(raw)
          if (tokens.length === 0) throw new Error('No Figma tokens found in JSON.')
          const count = await syncTokensToWorkspace(tokens, ctx.tokens, bridge, 'Import Figma design tokens')
          setResult(`Synced ${count} Figma token(s) to tokens.css`, 'ok')
          return
        }
        const clean = sanitizeMarkup(raw)
        const tokens = extractSvgColorTokens(clean, 'figma')
        const synced = await syncTokensToWorkspace(tokens, ctx.tokens, bridge, 'Import Figma artwork colors')
        await commitImportedMarkup({
          name: 'figma-import',
          fragmentHtml: `<div data-doop-id="figma-art" style="display:grid;place-items:center;padding:16px">${clean}</div>`,
          intent: 'Import Figma selection',
          ctx,
          bridge,
        })
        setResult(`Imported Figma layer (${synced} color token(s))`, 'ok')
      })().catch((err: unknown) => {
        setResult(err instanceof Error ? err.message : 'Figma import failed', 'err')
      })
    })

    const aiTextarea = root.querySelector('#imp-ai-svg') as HTMLTextAreaElement | null
    const aiFileInput = root.querySelector('#imp-ai-file') as HTMLInputElement | null
    aiFileInput?.addEventListener('change', () => {
      const file = aiFileInput.files?.[0]
      if (!file || !aiTextarea) return
      void file.text().then((text) => {
        aiTextarea.value = text
      })
    })

    root.querySelector('#imp-ai-run')?.addEventListener('click', () => {
      const raw = aiTextarea?.value.trim() ?? ''
      if (!raw) return
      const extractTokens = Boolean((root.querySelector('#imp-ai-tokens') as HTMLInputElement | null)?.checked)
      busy = true
      rerender()

      void (async () => {
        const svgMatch = /<svg\b[\s\S]*<\/svg>/i.exec(raw)
        const cleanSvg = sanitizeMarkup(svgMatch ? svgMatch[0] : raw)
        if (!/<svg\b/i.test(cleanSvg)) {
          throw new Error('Expected SVG markup (export SVG or PDF-compatible .ai containing SVG).')
        }
        let synced = 0
        if (extractTokens) {
          const tokens = extractSvgColorTokens(cleanSvg, 'ai')
          synced = await syncTokensToWorkspace(tokens, ctx.tokens, bridge, 'Import Illustrator color tokens')
        }
        await commitImportedMarkup({
          name: 'illustrator-vector',
          fragmentHtml: `<figure data-doop-id="ai-vector" style="display:grid;place-items:center;padding:16px">${cleanSvg}</figure>`,
          intent: 'Import Illustrator vector SVG',
          ctx,
          bridge,
        })
        setResult(`Imported Illustrator SVG (${synced} color token(s))`, 'ok')
      })().catch((err: unknown) => {
        setResult(err instanceof Error ? err.message : 'Illustrator import failed', 'err')
      })
    })
  },
}

export default plugin
