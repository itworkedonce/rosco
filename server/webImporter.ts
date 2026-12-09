import { existsSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import puppeteer from 'puppeteer-core'

export interface BrowserRenderResult {
  finalUrl: string
  title: string
  width: number
  height: number
  inlineCss: string
  externalSheetHrefs: string[]
  bodyHtml: string
  rootVars: Array<{ name: string; value: string }>
}

function listSubdirs(root: string, prefix: string): string[] {
  if (!existsSync(root)) return []
  try {
    return readdirSync(root, { withFileTypes: true })
      .filter((d) => d.isDirectory() && (!prefix || d.name.startsWith(prefix)))
      .map((d) => d.name)
      .sort()
      .reverse()
  } catch {
    return []
  }
}

/** Locate a local Chrome/Chromium executable for headless rendering. */
export function findChromeExecutable(): string | null {
  const systemCandidates = [
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ]
  for (const candidate of systemCandidates) {
    if (existsSync(candidate)) return candidate
  }

  const home = homedir()
  const puppeteerRoot = path.join(home, '.cache', 'puppeteer', 'chrome')
  for (const dir of listSubdirs(puppeteerRoot, '')) {
    const candidate = path.join(puppeteerRoot, dir, 'chrome-linux64', 'chrome')
    if (existsSync(candidate)) return candidate
  }

  const playwrightRoot = path.join(home, '.cache', 'ms-playwright')
  for (const dir of listSubdirs(playwrightRoot, 'chromium-')) {
    const candidate = path.join(playwrightRoot, dir, 'chrome-linux64', 'chrome')
    if (existsSync(candidate)) return candidate
  }

  return null
}

/**
 * Render a public http(s) page in headless Chrome so client-rendered SPAs,
 * lazy images, and hydration styles are captured in the resulting HTML & CSS.
 * Returns `null` if no Chrome executable is installed.
 */
export async function renderPageWithBrowser(rawUrl: string): Promise<BrowserRenderResult | null> {
  const executablePath = findChromeExecutable()
  if (!executablePath) return null

  const parsed = new URL(rawUrl)
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only http:// and https:// URLs are supported.')
  }

  const browser = await puppeteer.launch({
    executablePath,
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
  })

  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 1280, height: 900, deviceScaleFactor: 1 })
    await page.setRequestInterception(true)
    page.on('request', (req) => {
      const reqUrl = req.url()
      if (/^(?:https?:|data:|blob:)/i.test(reqUrl)) {
        void req.continue()
      } else {
        void req.abort()
      }
    })

    await page.goto(parsed.toString(), { waitUntil: 'networkidle2', timeout: 15000 }).catch(() => {})
    await new Promise((resolve) => setTimeout(resolve, 450))

    const captured = await page.evaluate(() => {
      const cssParts: string[] = []
      const externalHrefs: string[] = []

      for (const sheet of Array.from(document.styleSheets)) {
        try {
          const rules = Array.from(sheet.cssRules)
          cssParts.push(rules.map((r) => r.cssText).join('\n'))
        } catch {
          if (sheet.href) externalHrefs.push(sheet.href)
        }
      }

      const rootVars: Array<{ name: string; value: string }> = []
      const rootComputed = getComputedStyle(document.documentElement)
      for (let i = 0; i < rootComputed.length; i += 1) {
        const prop = rootComputed[i]
        if (prop && prop.startsWith('--')) {
          const val = rootComputed.getPropertyValue(prop).trim()
          if (val) rootVars.push({ name: prop, value: val })
        }
      }

      for (const img of Array.from(document.querySelectorAll('img'))) {
        const resolved = img.currentSrc || img.src
        if (resolved) img.setAttribute('src', resolved)
        img.removeAttribute('loading')
      }

      const clone = document.body.cloneNode(true) as HTMLElement
      clone
        .querySelectorAll('script, iframe, frame, frameset, object, embed, applet, noscript, template')
        .forEach((el) => {
          el.remove()
        })

      const scrollHeight = Math.max(document.documentElement.scrollHeight, document.body.scrollHeight, 900)
      return {
        finalUrl: window.location.href,
        title: document.title || window.location.hostname,
        width: 1280,
        height: Math.min(scrollHeight, 6000),
        inlineCss: cssParts.join('\n'),
        externalSheetHrefs: externalHrefs,
        bodyHtml: clone.innerHTML.trim(),
        rootVars,
      }
    })

    return captured
  } finally {
    await browser.close().catch(() => {})
  }
}
