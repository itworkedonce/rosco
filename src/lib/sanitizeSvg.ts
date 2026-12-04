const ALLOWED_SVG_TAGS = new Set([
  'svg',
  'g',
  'path',
  'circle',
  'ellipse',
  'rect',
  'line',
  'polyline',
  'polygon',
  'title',
])

const ALLOWED_SVG_ATTRS = new Set([
  'xmlns',
  'viewbox',
  'width',
  'height',
  'fill',
  'stroke',
  'stroke-width',
  'stroke-linecap',
  'stroke-linejoin',
  'stroke-dasharray',
  'stroke-dashoffset',
  'd',
  'cx',
  'cy',
  'r',
  'rx',
  'ry',
  'x',
  'y',
  'x1',
  'y1',
  'x2',
  'y2',
  'points',
  'transform',
  'opacity',
  'fill-opacity',
  'stroke-opacity',
  'fill-rule',
  'clip-rule',
])

const ALLOWED_OVERLAY_TAGS = new Set([...ALLOWED_SVG_TAGS, 'text', 'tspan', 'defs', 'marker'])

const ALLOWED_OVERLAY_ATTRS = new Set([
  ...ALLOWED_SVG_ATTRS,
  'font-size',
  'font-family',
  'font-weight',
  'text-anchor',
  'dominant-baseline',
  'dx',
  'dy',
  'id',
])

function isSafeAttrValue(value: string): boolean {
  const lower = value.trim().toLowerCase()
  if (lower.includes('javascript:') || lower.includes('vbscript:')) return false
  if (lower.includes('expression(') || lower.includes('url(')) return false
  if (lower.startsWith('data:')) return false
  return true
}

function serializeAllowedAttrs(el: Element, allowedAttrs: ReadonlySet<string>): string {
  const parts: string[] = []
  for (const attr of Array.from(el.attributes)) {
    const lower = attr.name.toLowerCase()
    if (lower.startsWith('on')) continue
    if (!allowedAttrs.has(lower)) continue
    if (!isSafeAttrValue(attr.value)) continue
    const escaped = attr.value
      .replace(/&/g, '&amp;')
      .replace(/"/g, '&quot;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
    const outName = lower === 'viewbox' ? 'viewBox' : lower
    parts.push(`${outName}="${escaped}"`)
  }
  return parts.length > 0 ? ` ${parts.join(' ')}` : ''
}

function serializeSanitizedNode(
  node: Node,
  allowedTags: ReadonlySet<string>,
  allowedAttrs: ReadonlySet<string>,
  allowText: boolean,
): string {
  if (node.nodeType === Node.TEXT_NODE) {
    if (!allowText) return ''
    const txt = node.textContent ?? ''
    return txt.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return ''
  const el = node as Element
  const tag = el.tagName.toLowerCase()
  if (!allowedTags.has(tag)) return ''
  const attrs = serializeAllowedAttrs(el, allowedAttrs)
  const children = Array.from(el.childNodes)
    .map((child) => serializeSanitizedNode(child, allowedTags, allowedAttrs, allowText || tag === 'title'))
    .join('')
  return `<${tag}${attrs}>${children}</${tag}>`
}

/**
 * Sanitize untrusted plugin-supplied inline SVG markup into a fixed 16x16 icon
 * using an allowlist of geometric SVG elements and presentation attributes.
 */
export function sanitizeInlineSvg(raw: string): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed || !trimmed.toLowerCase().includes('<svg')) return null

  if (typeof DOMParser === 'undefined') {
    if (/<\s*(?:script|foreignObject|iframe|object|embed|style|use|image)\b/i.test(trimmed)) return null
    if (/\son[a-z]+\s*=|javascript:|data:/i.test(trimmed)) return null
    return trimmed
  }

  const doc = new DOMParser().parseFromString(trimmed, 'image/svg+xml')
  if (doc.querySelector('parsererror')) return null
  const root = doc.documentElement
  if (!root || root.tagName.toLowerCase() !== 'svg') return null

  const viewBox = root.getAttribute('viewBox') ?? '0 0 24 24'
  const inner = Array.from(root.childNodes)
    .map((child) => serializeSanitizedNode(child, ALLOWED_SVG_TAGS, ALLOWED_SVG_ATTRS, false))
    .join('')
  if (!inner.trim()) return null

  const safeViewBox = isSafeAttrValue(viewBox)
    ? viewBox.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    : '0 0 24 24'
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${safeViewBox}" width="16" height="16" aria-hidden="true">${inner}</svg>`
}

/**
 * Sanitize stage overlay SVG fragment markup emitted by plugins into
 * `<svg id="stage-plugin-overlay">` (blocks scripts, handlers, foreignObject, and frames).
 */
export function sanitizeStageOverlaySvg(raw: string | null): string | null {
  if (!raw || typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed) return null

  if (typeof DOMParser === 'undefined') {
    return trimmed
      .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
      .replace(/<foreignObject\b[^>]*>[\s\S]*?<\/foreignObject>/gi, '')
      .replace(/<iframe\b[^>]*>[\s\S]*?<\/iframe>/gi, '')
      .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
      .replace(/javascript:/gi, '')
  }

  const wrapped = `<svg xmlns="http://www.w3.org/2000/svg">${trimmed}</svg>`
  const doc = new DOMParser().parseFromString(wrapped, 'image/svg+xml')
  if (doc.querySelector('parsererror')) {
    return trimmed
      .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
      .replace(/<foreignObject\b[^>]*>[\s\S]*?<\/foreignObject>/gi, '')
      .replace(/<iframe\b[^>]*>[\s\S]*?<\/iframe>/gi, '')
      .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
      .replace(/javascript:/gi, '')
  }
  const root = doc.documentElement
  const sanitized = Array.from(root.childNodes)
    .map((child) => serializeSanitizedNode(child, ALLOWED_OVERLAY_TAGS, ALLOWED_OVERLAY_ATTRS, true))
    .join('')
  return sanitized.trim() || null
}
