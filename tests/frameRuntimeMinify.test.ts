import { describe, expect, it } from 'vitest'
import type { ResolvedConfig } from 'vite'
import { buildFrameRuntime, frameRuntime } from '../src/frame-runtime/vitePlugin'

describe('the frame runtime minification and plugin', () => {
  /* every frame compiles its own copy, so production ships it minified, and
     in one-byte characters: one above U+00FF makes V8 compile it slower */
  it('minified, is still one strict IIFE, smaller and all one-byte', async () => {
    const readable = await buildFrameRuntime()
    const { code } = await buildFrameRuntime({ minify: true })
    expect(code.startsWith('"use strict";(()=>{')).toBe(true)
    expect(code.trimEnd().endsWith('})();')).toBe(true)
    expect(code).not.toMatch(/<\/script|<!--/i)
    expect(code).not.toMatch(/[\u0100-\uffff]/)
    expect(code.length).toBeLessThan(readable.code.length * 0.7)
  })

  it('minifies in a production build and stays readable otherwise', async () => {
    async function loadRuntime(isProduction: boolean): Promise<string> {
      const plugin = frameRuntime()
      expect(plugin.name).toBe('rosco:frame-runtime')
      const configResolved = plugin.configResolved as (config: Pick<ResolvedConfig, 'isProduction'>) => void
      const resolveId = plugin.resolveId as (id: string) => string | null
      const load = plugin.load as (this: { addWatchFile(file: string): void }, id: string) => Promise<string>
      configResolved({ isProduction })
      const id = resolveId('virtual:frame-runtime')
      if (!id) throw new Error('the plugin did not resolve its module')
      return load.call({ addWatchFile() {} }, id)
    }

    const minified = await buildFrameRuntime({ minify: true })
    const readable = await buildFrameRuntime()
    expect(await loadRuntime(true)).toBe(`export default ${JSON.stringify(minified.code)}`)
    expect(await loadRuntime(false)).toBe(`export default ${JSON.stringify(readable.code)}`)
  })
})
