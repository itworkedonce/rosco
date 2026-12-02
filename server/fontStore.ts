import { createHash } from 'node:crypto'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import path from 'node:path'
import {
  FONT_HEADER_END,
  FONT_HEADER_START,
  flushBinaryToDisk,
  flushFileToDisk,
} from '../packages/design-engine/src/index.ts'
import { MAX_FONT_BYTES, fontFaceRule, type CustomFont, type FontFormat, type FontStyle } from '../shared/fonts.ts'
import { WEB_FONTS_ORIGIN, webFontByFamily } from '../shared/webFonts.ts'

export interface WorkspaceFontsState {
  googleFonts: string[]
  customFonts: CustomFont[]
}

const FONT_EXT_TO_FORMAT: Record<string, FontFormat> = {
  '.woff2': 'woff2',
  '.woff': 'woff',
  '.ttf': 'truetype',
  '.otf': 'opentype',
}

const FONT_EXT_TO_MIME: Record<string, string> = {
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
}

const WEIGHT_KEYWORDS: Array<[RegExp, string]> = [
  [/\b(?:extra-?light|ultra-?light|extralight|ultralight)\b/i, '200'],
  [/\b(?:semi-?bold|demi-?bold|semibold|demibold)\b/i, '600'],
  [/\b(?:extra-?bold|ultra-?bold|extrabold|ultrabold)\b/i, '800'],
  [/\b(?:thin|hairline)\b/i, '100'],
  [/\blight\b/i, '300'],
  [/\b(?:regular|normal|book|roman)\b/i, '400'],
  [/\bmedium\b/i, '500'],
  [/\bbold\b/i, '700'],
  [/\b(?:black|heavy)\b/i, '900'],
  [/\b(?:variable|vf)\b/i, '100 900'],
]

export class FontStoreError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

export function fontMimeFromFilename(filename: string): string | null {
  const ext = path.extname(filename).toLowerCase()
  return FONT_EXT_TO_MIME[ext] ?? null
}

export function fontsRegistryPath(workspaceRoot: string): string {
  return path.join(path.resolve(workspaceRoot), '.canvas', 'fonts.json')
}

export function fontsAssetsDir(workspaceRoot: string): string {
  return path.join(path.resolve(workspaceRoot), 'assets', 'fonts')
}

export function sanitizeFontFilename(rawName: string): string {
  const base = path.basename(rawName.trim().replace(/\\/g, '/'))
  const ext = path.extname(base).toLowerCase()
  if (!FONT_EXT_TO_FORMAT[ext]) {
    throw new FontStoreError(400, `Unsupported font format "${ext || 'unknown'}". Allowed: .woff2, .woff, .ttf, .otf.`)
  }
  const stem = base
    .slice(0, -ext.length)
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
  const safeStem = stem || `font-${Date.now()}`
  return `${safeStem}${ext}`
}

export function inferFontMetadata(filename: string): {
  family: string
  weight: string
  style: FontStyle
  format: FontFormat
} {
  const ext = path.extname(filename).toLowerCase()
  const format = FONT_EXT_TO_FORMAT[ext]
  if (!format) {
    throw new FontStoreError(400, `Unsupported font extension "${ext || 'none'}".`)
  }

  const rawStem = path.basename(filename, path.extname(filename))
  const tokens = rawStem
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .trim()

  let style: FontStyle = 'normal'
  let weight = '400'

  if (/\b(?:italic|ital|obl|oblique)\b/i.test(tokens)) {
    style = 'italic'
  }

  for (const [re, mapped] of WEIGHT_KEYWORDS) {
    if (re.test(tokens)) {
      weight = mapped
      break
    }
  }
  const numericWeight = /\b([1-9]00)\b/.exec(tokens)
  if (numericWeight?.[1]) {
    weight = numericWeight[1]
  }

  const familyCleaned = tokens
    .replace(/\b(?:italic|ital|obl|oblique|variable|vf)\b/gi, ' ')
    .replace(/\b(?:extra-?light|ultra-?light|semi-?bold|demi-?bold|extra-?bold|ultra-?bold)\b/gi, ' ')
    .replace(/\b(?:thin|hairline|light|regular|normal|book|roman|medium|bold|black|heavy)\b/gi, ' ')
    .replace(/\b[1-9]00\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

  const family = familyCleaned || rawStem.replace(/[_-]+/g, ' ').trim() || 'Custom Font'
  return { family, weight, style, format }
}

function normalizeWeight(raw?: string): string | undefined {
  if (!raw) return undefined
  const clean = raw.trim().replace(/\s+/g, ' ')
  if (!clean) return undefined
  if (/^\d{3}(\s+\d{3})?$/.test(clean)) return clean
  for (const [re, mapped] of WEIGHT_KEYWORDS) {
    if (re.test(clean)) return mapped
  }
  return undefined
}

function normalizeStyle(raw?: string): FontStyle | undefined {
  if (!raw) return undefined
  const lower = raw.trim().toLowerCase()
  if (lower === 'italic' || lower === 'oblique') return 'italic'
  if (lower === 'normal') return 'normal'
  return undefined
}

export function readWorkspaceFonts(workspaceRoot: string): WorkspaceFontsState {
  const regPath = fontsRegistryPath(workspaceRoot)
  if (!existsSync(regPath)) {
    return { googleFonts: [], customFonts: [] }
  }
  try {
    const parsed = JSON.parse(readFileSync(regPath, 'utf8')) as unknown
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return { googleFonts: [], customFonts: [] }
    }
    const rec = parsed as Record<string, unknown>
    const googleFonts = Array.isArray(rec.googleFonts)
      ? rec.googleFonts.filter((g): g is string => typeof g === 'string' && g.trim().length > 0)
      : []
    const customFonts = Array.isArray(rec.customFonts)
      ? rec.customFonts.filter(
          (f): f is CustomFont =>
            typeof f === 'object' &&
            f !== null &&
            typeof (f as CustomFont).id === 'string' &&
            typeof (f as CustomFont).family === 'string' &&
            typeof (f as CustomFont).url === 'string' &&
            typeof (f as CustomFont).fileName === 'string',
        )
      : []
    return { googleFonts, customFonts }
  } catch {
    return { googleFonts: [], customFonts: [] }
  }
}

async function writeWorkspaceFonts(workspaceRoot: string, state: WorkspaceFontsState): Promise<void> {
  await flushFileToDisk(fontsRegistryPath(workspaceRoot), JSON.stringify(state, null, 2) + '\n')
}

export function buildGoogleFontsImportUrl(families: readonly string[]): string | null {
  const seen = new Set<string>()
  const params: string[] = []
  for (const raw of families) {
    const clean = raw.trim()
    if (!clean) continue
    const key = clean.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    const roster = webFontByFamily(clean)
    if (roster) {
      params.push(`family=${roster.family.replace(/ /g, '+')}:${roster.axes}`)
    } else {
      params.push(`family=${encodeURIComponent(clean).replace(/%20/g, '+')}`)
    }
  }
  if (params.length === 0) return null
  return `${WEB_FONTS_ORIGIN}/css2?${params.join('&')}&display=swap`
}

export function buildManagedFontsCssBlock(state: WorkspaceFontsState): string {
  const lines: string[] = []
  const googleUrl = buildGoogleFontsImportUrl(state.googleFonts)
  if (googleUrl) {
    lines.push(`@import url(${JSON.stringify(googleUrl)});`)
  }
  for (const font of state.customFonts) {
    lines.push(fontFaceRule(font))
  }
  if (lines.length === 0) return ''
  return `${FONT_HEADER_START}\n${lines.join('\n')}\n${FONT_HEADER_END}`
}

export async function uploadWorkspaceFont(
  workspaceRoot: string,
  input: {
    filename: string
    bytes: Uint8Array
    family?: string
    weight?: string
    style?: string
  },
): Promise<{ font: CustomFont; state: WorkspaceFontsState }> {
  if (!input.bytes || input.bytes.byteLength === 0) {
    throw new FontStoreError(400, 'Font file must not be empty.')
  }
  if (input.bytes.byteLength > MAX_FONT_BYTES) {
    throw new FontStoreError(413, `Font file exceeds 10 MB limit (${input.bytes.byteLength} bytes).`)
  }

  const safeFilename = sanitizeFontFilename(input.filename)
  const inferred = inferFontMetadata(safeFilename)
  const family = input.family?.trim() || inferred.family
  const weight = normalizeWeight(input.weight) ?? inferred.weight
  const style = normalizeStyle(input.style) ?? inferred.style

  const targetDir = fontsAssetsDir(workspaceRoot)
  const absPath = path.resolve(targetDir, safeFilename)
  if (!absPath.startsWith(targetDir + path.sep)) {
    throw new FontStoreError(400, 'Invalid font filename.')
  }

  await flushBinaryToDisk(absPath, input.bytes)

  const id = createHash('sha256')
    .update(`${family.toLowerCase()}|${weight}|${style}|${safeFilename}`)
    .digest('hex')
    .slice(0, 12)

  const font: CustomFont = {
    id,
    family,
    weight,
    style,
    format: inferred.format,
    url: `/assets/fonts/${safeFilename}`,
    fileName: safeFilename,
    size: input.bytes.byteLength,
    createdAt: Date.now(),
  }

  const state = readWorkspaceFonts(workspaceRoot)
  const nextCustomFonts = state.customFonts.filter(
    (f) =>
      !(
        f.id === font.id ||
        f.fileName === font.fileName ||
        (f.family.toLowerCase() === font.family.toLowerCase() && f.weight === font.weight && f.style === font.style)
      ),
  )
  nextCustomFonts.push(font)

  const nextState: WorkspaceFontsState = {
    googleFonts: state.googleFonts,
    customFonts: nextCustomFonts,
  }
  await writeWorkspaceFonts(workspaceRoot, nextState)
  return { font, state: nextState }
}

export async function deleteWorkspaceFont(
  workspaceRoot: string,
  fontId: string,
): Promise<{ deleted: boolean; state: WorkspaceFontsState }> {
  const state = readWorkspaceFonts(workspaceRoot)
  const target = state.customFonts.find((f) => f.id === fontId)
  if (!target) {
    return { deleted: false, state }
  }

  const nextCustomFonts = state.customFonts.filter((f) => f.id !== fontId)
  const nextState: WorkspaceFontsState = {
    googleFonts: state.googleFonts,
    customFonts: nextCustomFonts,
  }
  await writeWorkspaceFonts(workspaceRoot, nextState)

  if (!nextCustomFonts.some((f) => f.fileName === target.fileName)) {
    const absPath = path.resolve(fontsAssetsDir(workspaceRoot), target.fileName)
    if (absPath.startsWith(fontsAssetsDir(workspaceRoot) + path.sep) && existsSync(absPath)) {
      rmSync(absPath, { force: true })
    }
  }

  return { deleted: true, state: nextState }
}

export async function setWorkspaceGoogleFonts(
  workspaceRoot: string,
  families: readonly string[],
): Promise<WorkspaceFontsState> {
  const seen = new Set<string>()
  const nextGoogle: string[] = []
  for (const raw of families) {
    if (typeof raw !== 'string') continue
    const clean = raw.trim()
    if (!clean) continue
    const key = clean.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    const roster = webFontByFamily(clean)
    nextGoogle.push(roster ? roster.family : clean)
  }

  const current = readWorkspaceFonts(workspaceRoot)
  const nextState: WorkspaceFontsState = {
    googleFonts: nextGoogle,
    customFonts: current.customFonts,
  }
  await writeWorkspaceFonts(workspaceRoot, nextState)
  return nextState
}
