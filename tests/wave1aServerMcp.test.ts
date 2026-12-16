import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { clampScreenshotDelayMs, MAX_SCREENSHOT_DELAY_MS } from '../packages/local-contracts/src/index.ts'
import { callMcpTool } from '../packages/local-mcp/src/tools.ts'
import type { LocalMcpBridge, ScreenshotOptions, ScreenshotResult } from '../packages/local-mcp/src/bridge.ts'
import { localStore } from '../server/localStore.ts'

describe('capture_screenshot delayMs contract and validation', () => {
  it('clamps delayMs within 0..MAX_SCREENSHOT_DELAY_MS', () => {
    expect(clampScreenshotDelayMs()).toBe(0)
    expect(clampScreenshotDelayMs(-50)).toBe(0)
    expect(clampScreenshotDelayMs(250.6)).toBe(251)
    expect(clampScreenshotDelayMs(MAX_SCREENSHOT_DELAY_MS + 5000)).toBe(MAX_SCREENSHOT_DELAY_MS)
  })

  it('forwards valid delayMs through callMcpTool and rejects out-of-range delayMs', async () => {
    const captureScreenshot = vi.fn(
      async (artifactId: string, options: ScreenshotOptions = {}): Promise<ScreenshotResult> => ({
        artifactId,
        mimeType: 'image/png',
        width: options.width ?? 1280,
        height: options.height ?? 800,
        byteLength: 4,
        delayMs: clampScreenshotDelayMs(options.delayMs),
        base64: 'AQIDBA==',
      }),
    )
    const mockBridge = { captureScreenshot } as unknown as LocalMcpBridge

    const okRes = await callMcpTool('capture_screenshot', { artifactId: 'starter', delayMs: 350 }, mockBridge)
    expect(okRes.isError).not.toBe(true)
    expect(captureScreenshot).toHaveBeenCalledWith('starter', { delayMs: 350 })
    const textBlock = okRes.content.find((item) => item.type === 'text')
    expect(textBlock && 'text' in textBlock ? JSON.parse(textBlock.text) : null).toMatchObject({
      artifactId: 'starter',
      delayMs: 350,
    })

    const badRes = await callMcpTool(
      'capture_screenshot',
      { artifactId: 'starter', delayMs: MAX_SCREENSHOT_DELAY_MS + 1 },
      mockBridge,
    )
    expect(badRes.isError).toBe(true)
  })
})

describe('localStore.flushPendingWrites', () => {
  let tempRoot: string | null = null

  afterEach(() => {
    localStore.close()
    if (tempRoot) {
      rmSync(tempRoot, { recursive: true, force: true })
      tempRoot = null
    }
  })

  it('drains queued debounced frame writes before closing', async () => {
    tempRoot = mkdtempSync(path.join(os.tmpdir(), 'rosco-flush-test-'))
    const artifactsDir = path.join(tempRoot, 'design-system', 'artifacts')
    mkdirSync(artifactsDir, { recursive: true })
    const htmlPath = path.join(artifactsDir, 'hero.html')
    writeFileSync(htmlPath, '<!doctype html><html><body><h1>Initial</h1></body></html>', 'utf8')
    writeFileSync(path.join(tempRoot, 'design-system', 'tokens.css'), ':root {}\n', 'utf8')

    localStore.init(tempRoot)

    const updatedHtml = '<!doctype html><html><body><h1>Flushed on shutdown</h1></body></html>'
    const editResult = await localStore.uiEditFrame('hero', {
      html: updatedHtml,
      flush: false,
    })
    expect(editResult.ok).toBe(true)
    expect(editResult.write?.queued).toBe(true)

    await localStore.flushPendingWrites(2000)
    expect(existsSync(htmlPath)).toBe(true)
    expect(readFileSync(htmlPath, 'utf8')).toBe(updatedHtml)
  })
})
