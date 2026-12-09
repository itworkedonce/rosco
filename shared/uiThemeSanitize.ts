export const MAX_UI_THEME_BYTES = 256 * 1024

export interface SanitizedUiThemeResult {
  css: string
  modified: boolean
  warnings: string[]
}

const LOCKOUT_SELECTOR_RE =
  /(?:^|[\s,>+~])(?:html|body|#root|\[role=["']?(?:dialog|alertdialog)["']?\]|\[data-slot=["']?toast["']?\])(?:$|[\s,>+~:[.])/i

function stripLockoutDeclarations(blockBody: string): { body: string; stripped: boolean } {
  let stripped = false
  const cleaned = blockBody.replace(
    /(?:^|;)\s*(display\s*:\s*none|visibility\s*:\s*(?:hidden|collapse)|pointer-events\s*:\s*none|opacity\s*:\s*0(?:\.0+)?)\s*(?:!important)?\s*(?=;|$)/gi,
    (full) => {
      stripped = true
      return full.startsWith(';') ? ';' : ''
    },
  )
  return { body: cleaned, stripped }
}

const textEncoder = new TextEncoder()

function utf8ByteLength(value: string): number {
  return textEncoder.encode(value).byteLength
}

/**
 * Sanitize `.canvas/ui-theme.css` so malformed or adversarial CSS cannot:
 * - Break out of `<style>` with `</style>`
 * - Leave unclosed comments (`/* ...`) or unbalanced braces (`{` / `}`)
 * - Lock out `html`, `body`, `#root`, Radix dialogs, or studio toasts.
 */
export function sanitizeUiThemeCss(rawCss: string): SanitizedUiThemeResult {
  const warnings: string[] = []
  let css = rawCss
  let modified = false

  // Guard byte limit while preserving valid UTF-8 characters.
  if (utf8ByteLength(css) > MAX_UI_THEME_BYTES) {
    let end = css.length
    while (end > 0 && utf8ByteLength(css.slice(0, end)) > MAX_UI_THEME_BYTES) {
      end = Math.floor(end * 0.9)
    }
    css = css.slice(0, end)
    modified = true
    warnings.push(`Truncated UI theme CSS to ${MAX_UI_THEME_BYTES} bytes.`)
  }

  // Prevent breaking out of <style> tags.
  const withoutStyleClose = css.replace(/<\/style\b[^>]*>/gi, '').replace(/<\/style/gi, '')
  if (withoutStyleClose !== css) {
    css = withoutStyleClose
    modified = true
    warnings.push('Stripped disallowed </style> breakout sequence from UI theme CSS.')
  }

  // Repair unclosed comments and unbalanced curly braces outside comments/strings.
  let out = ''
  let depth = 0
  let inComment = false
  let quote: '"' | "'" | null = null
  let droppedExtraClose = false

  for (let i = 0; i < css.length; i += 1) {
    const ch = css[i]!
    const next = css[i + 1]

    if (inComment) {
      out += ch
      if (ch === '*' && next === '/') {
        out += '/'
        i += 1
        inComment = false
      }
      continue
    }

    if (quote !== null) {
      out += ch
      if (ch === '\\' && next !== undefined) {
        out += next
        i += 1
      } else if (ch === quote) {
        quote = null
      } else if (ch === '\n' || ch === '\r') {
        // Recover from an unclosed string on the same line by closing before newline.
        out = out.slice(0, -1) + quote + ch
        quote = null
        modified = true
        const msg = 'Auto-closed unclosed string literal in UI theme CSS.'
        if (!warnings.includes(msg)) warnings.push(msg)
      }
      continue
    }

    if (ch === '/' && next === '*') {
      inComment = true
      out += '/*'
      i += 1
      continue
    }

    if (ch === '"' || ch === "'") {
      quote = ch
      out += ch
      continue
    }

    if (ch === '{') {
      depth += 1
      out += ch
      continue
    }

    if (ch === '}') {
      if (depth === 0) {
        droppedExtraClose = true
        modified = true
        continue
      }
      depth -= 1
      out += ch
      continue
    }

    out += ch
  }

  if (quote !== null) {
    out += quote
    modified = true
    warnings.push('Auto-closed trailing string literal in UI theme CSS.')
  }
  if (inComment) {
    out += ' */'
    modified = true
    warnings.push('Auto-closed unclosed comment block in UI theme CSS.')
  }
  if (droppedExtraClose) {
    warnings.push('Removed unmatched closing brace "}" from UI theme CSS.')
  }
  if (depth > 0) {
    out += '}'.repeat(depth)
    modified = true
    warnings.push(`Auto-closed ${depth} unclosed brace${depth === 1 ? '' : 's'} in UI theme CSS.`)
  }

  // Neutralize lockout declarations inside single-level rules targeting critical surfaces.
  let neutralizedLockout = false
  out = out.replace(/([^{}@]+)\{([^{}]*)\}/g, (full, selector: string, body: string) => {
    if (!LOCKOUT_SELECTOR_RE.test(selector)) return full
    const cleaned = stripLockoutDeclarations(body)
    if (!cleaned.stripped) return full
    neutralizedLockout = true
    return `${selector}{${cleaned.body}}`
  })
  if (neutralizedLockout && !out.includes('rosco-ui-lockout-guard')) {
    modified = true
    warnings.push('Neutralized UI lockout CSS declarations on root/dialog/toast surfaces.')
    out +=
      '\n/* rosco-ui-lockout-guard */\n' +
      ':is(html, body, #root, [data-slot="toast"], [role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]) {\n' +
      '  visibility: visible !important;\n' +
      '  pointer-events: auto !important;\n' +
      '}\n'
  }

  return { css: out, modified, warnings }
}
