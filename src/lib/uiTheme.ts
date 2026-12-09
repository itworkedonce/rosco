import { useSyncExternalStore } from 'react'
import { api } from './api'
import { sanitizeUiThemeCss } from '../../shared/uiThemeSanitize'

export const UI_THEME_STYLE_ID = 'rosco-ui-theme'

export interface UiThemeSnapshot {
  css: string
  exists: boolean
  bypassed: boolean
  updatedAt: number | null
}

export interface UiThemePreset {
  id: 'default' | 'frosted-glass' | 'compact-studio'
  label: string
  description: string
  css: string
}

export const UI_THEME_PRESETS: readonly UiThemePreset[] = [
  {
    id: 'default',
    label: 'Default',
    description: 'Clean Rosco studio surfaces with zero CSS overrides.',
    css: '',
  },
  {
    id: 'frosted-glass',
    label: 'Frosted Glass',
    description: 'Translucent panels with backdrop blur over the stage and reduced-transparency fallback.',
    css: `/* rosco:ui-theme preset:frosted-glass */
:root {
  --ui-surface-bg: rgba(255, 255, 255, 0.74);
  --ui-surface-elevated: rgba(255, 255, 255, 0.82);
  --ui-backdrop-blur: 16px;
  --ui-border-color: rgba(17, 17, 17, 0.08);
}

.dark {
  --ui-surface-bg: rgba(26, 26, 28, 0.74);
  --ui-surface-elevated: rgba(32, 32, 36, 0.82);
  --ui-backdrop-blur: 16px;
  --ui-border-color: rgba(255, 255, 255, 0.12);
}

:is(
  [data-slot='layers-panel'],
  [data-slot='inspector'],
  [data-slot='activity-panel'],
  [data-slot='side-rail'],
  [data-slot='toolbar'],
  [data-slot='bar-pill'],
  [data-slot='top-bar'][data-variant='docked']
) {
  -webkit-backdrop-filter: blur(var(--ui-backdrop-blur)) saturate(140%);
  backdrop-filter: blur(var(--ui-backdrop-blur)) saturate(140%);
  border: 1px solid var(--ui-border-color);
}

:is(
  [data-slot='layers-panel'] [data-slot='panel-header'],
  [data-slot='inspector'] [data-slot='panel-header'],
  [data-slot='activity-panel'] [data-slot='panel-header'],
  [data-slot='prompt-bar']
) {
  background-color: transparent;
}

@media (prefers-reduced-transparency: reduce) {
  :root,
  .dark {
    --ui-surface-bg: var(--surface);
    --ui-surface-elevated: var(--surface);
    --ui-backdrop-blur: 0px;
  }

  :is(
    [data-slot='layers-panel'],
    [data-slot='inspector'],
    [data-slot='activity-panel'],
    [data-slot='side-rail'],
    [data-slot='toolbar'],
    [data-slot='bar-pill'],
    [data-slot='top-bar'][data-variant='docked']
  ) {
    -webkit-backdrop-filter: none;
    backdrop-filter: none;
    background-color: var(--surface);
  }
}
`,
  },
  {
    id: 'compact-studio',
    label: 'Compact Studio',
    description: 'Tighter panel padding, 34px rails, slimmer drawers, and 36px headers.',
    css: `/* rosco:ui-theme preset:compact-studio */
:root {
  --ui-panel-padding: 8px;
  --ui-rail-width: 34px;
  --ui-left-drawer-width: 232px;
  --ui-right-drawer-width: 256px;
  --ui-radius: 10px;
}

[data-panel-root] [data-slot='panel-header'] {
  height: 36px;
  padding-left: 10px;
  padding-right: 8px;
}
`,
  },
]

export function isUiThemeResetBypassActive(search?: string): boolean {
  const raw =
    search !== undefined ? search : typeof window !== 'undefined' && window.location ? window.location.search : ''
  if (!raw) return false
  const params = new URLSearchParams(raw.startsWith('?') ? raw : `?${raw}`)
  if (!params.has('reset-ui')) return false
  const val = (params.get('reset-ui') ?? '').trim().toLowerCase()
  return val !== '0' && val !== 'false'
}

let currentSnapshot: UiThemeSnapshot = {
  css: '',
  exists: false,
  bypassed: isUiThemeResetBypassActive(),
  updatedAt: null,
}

const listeners = new Set<() => void>()

function emitSnapshot(next: UiThemeSnapshot): void {
  currentSnapshot = next
  listeners.forEach((listener) => listener())
}

export function getUiThemeSnapshot(): UiThemeSnapshot {
  return currentSnapshot
}

export function applyUiThemeCss(css: string, meta?: { updatedAt?: number | null }): void {
  const bypassed = isUiThemeResetBypassActive()
  const sanitizedCss = css.trim().length > 0 ? sanitizeUiThemeCss(css).css : ''
  const active = !bypassed && sanitizedCss.trim().length > 0

  if (typeof document !== 'undefined') {
    const existing = document.getElementById(UI_THEME_STYLE_ID)
    if (!active) {
      if (existing) existing.remove()
      document.documentElement.removeAttribute('data-ui-theme-active')
    } else {
      const styleEl = existing instanceof HTMLStyleElement ? existing : document.createElement('style')
      styleEl.id = UI_THEME_STYLE_ID
      styleEl.textContent = sanitizedCss
      document.head.appendChild(styleEl)
      document.documentElement.setAttribute('data-ui-theme-active', 'true')
    }
  }

  emitSnapshot({
    css: sanitizedCss,
    exists: sanitizedCss.trim().length > 0,
    bypassed,
    updatedAt: meta?.updatedAt ?? currentSnapshot.updatedAt,
  })

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('rosco:ui-theme-changed'))
  }
}

export async function initUiTheme(): Promise<void> {
  if (isUiThemeResetBypassActive()) {
    applyUiThemeCss('', { updatedAt: null })
    return
  }
  try {
    const res = await api.getUiTheme()
    applyUiThemeCss(res.css, { updatedAt: res.updatedAt })
  } catch {
    /* keep default studio theme if server is unavailable */
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useUiTheme(): UiThemeSnapshot {
  return useSyncExternalStore(subscribe, getUiThemeSnapshot)
}
