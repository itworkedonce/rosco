import { afterEach, expect, it, vi } from 'vitest'
import {
  addToCodex,
  canAddToCodex,
  codexDesktopLink,
  codexSetupTarget,
  parseCodexSetup,
} from '../src/lib/codexConnection'

afterEach(() => vi.unstubAllGlobals())

it.each(['https://rosco.design', 'https://design.example.com:8443', 'http://localhost:4301'])(
  'hands off %s with canvas context, without embedding commands or credentials',
  (origin) => {
    const link = codexDesktopLink(origin, 'canvas-123')
    const target = codexSetupTarget(link)!
    expect(target.startsWith('/desktop/connect/codex?')).toBe(true)
    expect(parseCodexSetup(new URL(target, origin).search, origin)).toEqual({ canvasId: 'canvas-123' })
    expect(parseCodexSetup(new URL(target, origin).search, 'https://other.example')).toBeNull()
  },
)

it('accepts the production www alias and strips unsupported handoff parameters', () => {
  const target = codexSetupTarget(
    `${codexDesktopLink('https://www.rosco.design')}\u0026command=evil\u0026canvas=../auth`,
  )!
  expect(target).not.toContain('command')
  expect(target).not.toContain('canvas')
  expect(parseCodexSetup(new URL(target, 'https://rosco.design').search, 'https://rosco.design')).toEqual({
    canvasId: undefined,
  })
})

it.each([
  'https://connect/codex?origin=https://rosco.design',
  'rosco://connect/other?origin=https://rosco.design',
  'rosco://auth?origin=https://rosco.design',
  'rosco://connect:123/codex?origin=https://rosco.design',
  'rosco://user@connect/codex?origin=https://rosco.design',
  'rosco://connect/codex?origin=https://rosco.design#fragment',
  'rosco://connect/codex',
  'rosco://connect/codex?origin=file:///tmp',
  'rosco://connect/codex?origin=https://rosco.design/mcp',
  'rosco://connect/codex?origin=https://user:secret@rosco.design',
  'rosco://connect/codex?origin=https://rosco.design?token=secret',
  'not a url',
])('ignores malformed or unrelated deep links: %s', (link) => {
  expect(codexSetupTarget(link)).toBeNull()
})

it('only calls the native installer with no externally selected server or command', async () => {
  const invoke = vi.fn().mockResolvedValue(undefined)
  vi.stubGlobal('__ROSCO_CODEX_SETUP__', true)
  vi.stubGlobal('__TAURI__', { core: { invoke } })
  expect(canAddToCodex()).toBe(true)
  await addToCodex()
  expect(invoke).toHaveBeenCalledExactlyOnceWith('codex_add_mcp')
})

it('does not call unknown IPC commands in older shells', async () => {
  const invoke = vi.fn()
  vi.stubGlobal('__TAURI__', { core: { invoke } })
  expect(canAddToCodex()).toBe(false)
  await expect(addToCodex()).rejects.toThrow('Update Rosco Desktop')
  expect(invoke).not.toHaveBeenCalled()
})
