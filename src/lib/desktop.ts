/* Rosco in the desktop shell (desktop/src-tauri). */

import { create } from 'zustand'
import { navigate } from '../App'
import { isDesktopShell } from './shell'
import { initWindowFrame } from './windowFrame'
import { NO_CANVAS, isViewCommand, runViewCommand, syncViewMenu } from './viewMenu'
import { initAppMenu } from './appMenu'
import { pressedKey } from './keys'
import { type Chord, matchesChord } from './actions/chords'

export type CanvasTab = { id: string; name: string }

type ShellWindow = Window & {
  __ROSCO_OPEN_EXTERNAL__?: boolean
  __TAURI__?: {
    core?: { invoke?: (command: string, args?: Record<string, unknown>) => Promise<unknown> }
    opener?: { openUrl?: (url: string) => Promise<void> }
    event?: { listen?: <T>(name: string, handler: (event: { payload: T }) => void) => Promise<() => void> }
    window?: { getCurrentWindow?: () => { close: () => Promise<void> } }
  }
}

const shellWindow = window as ShellWindow

let userId: string | null = 'local'

function storageKey(id: string) {
  return `rosco-open-tabs:${id}`
}

function load(id: string): CanvasTab[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(storageKey(id)) ?? '[]')
    return Array.isArray(parsed) ? parsed.filter((t): t is CanvasTab => typeof t?.id === 'string') : []
  } catch {
    return []
  }
}

export const useTabs = create<{ tabs: CanvasTab[] }>(() => ({ tabs: [] }))

function setTabs(tabs: CanvasTab[]) {
  useTabs.setState({ tabs })
  if (!userId) return
  try {
    localStorage.setItem(storageKey(userId), JSON.stringify(tabs))
  } catch {
    /* blocked storage only means tabs don't survive a relaunch */
  }
}

export function setTabsUser(id: string | null) {
  if (!isDesktopShell() || id === userId) return
  userId = id
  if (!id) {
    useTabs.setState({ tabs: [] })
    return
  }
  const restored = load(id)
  const current = useTabs.getState().tabs
  setTabs([...restored, ...current.filter((t) => !restored.some((r) => r.id === t.id))])
}

export function ensureTab(id: string, name?: string) {
  if (!isDesktopShell()) return
  const { tabs } = useTabs.getState()
  const tab = tabs.find((t) => t.id === id)
  if (!tab) setTabs([...tabs, { id, name: name || 'Untitled canvas' }])
  else if (name && tab.name !== name) setTabs(tabs.map((t) => (t.id === id ? { ...t, name } : t)))
}

export function openCanvasTab(id: string, name?: string): boolean {
  if (!isDesktopShell()) return false
  ensureTab(id, name)
  navigate(`/c/${id}`)
  return true
}

export function pruneTabs(liveIds: ReadonlySet<string>) {
  const { tabs } = useTabs.getState()
  const next = tabs.filter((t) => liveIds.has(t.id))
  if (next.length !== tabs.length) setTabs(next)
}

export function renameTab(id: string, name: string) {
  if (useTabs.getState().tabs.some((t) => t.id === id)) ensureTab(id, name)
}

export function closeTab(id: string, currentPath: string) {
  const { tabs } = useTabs.getState()
  const at = tabs.findIndex((t) => t.id === id)
  if (at < 0) return
  const next = tabs.filter((t) => t.id !== id)
  setTabs(next)
  if (currentPath === `/c/${id}`) {
    const neighbour = next[Math.min(at, next.length - 1)]
    navigate(neighbour ? `/c/${neighbour.id}` : '/')
  }
}

export function closeOtherTabs(id: string, currentPath: string) {
  const keep = useTabs.getState().tabs.find((t) => t.id === id)
  if (!keep) return
  setTabs([keep])
  if (currentPath !== `/c/${id}`) navigate(`/c/${id}`)
}

export function moveTab(id: string, toIndex: number) {
  const { tabs } = useTabs.getState()
  const from = tabs.findIndex((t) => t.id === id)
  if (from < 0) return
  const to = Math.max(0, Math.min(toIndex, tabs.length - 1))
  const tab = tabs[from]
  if (!tab || to === from) return
  const next = tabs.filter((t) => t.id !== id)
  next.splice(to, 0, tab)
  setTabs(next)
}

export const TAB_SHORTCUTS: readonly Chord[] = Array.from({ length: 9 }, (_, i) => ({
  code: `Digit${i + 1}`,
  mod: true,
}))

export function tabShortcutTarget(
  e: Pick<KeyboardEvent, 'key' | 'code' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>,
  tabs: readonly CanvasTab[],
  mac?: boolean,
): string | null {
  const slot = TAB_SHORTCUTS.findIndex((chord) => matchesChord(e, chord, mac))
  if (slot < 0) return null
  if (slot === 0) return '/'
  const tab = tabs[slot - 1]
  return tab ? `/c/${tab.id}` : null
}

export const SETTINGS_SHORTCUT: Chord = { code: 'Comma', mod: true }

export function shellShortcutTarget(
  e: Pick<KeyboardEvent, 'key' | 'code' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>,
  tabs: readonly CanvasTab[],
  mac?: boolean,
): string | null {
  if (matchesChord(e, SETTINGS_SHORTCUT, mac)) return '/settings'
  return tabShortcutTarget(e, tabs, mac)
}

export function closeAllTabs() {
  setTabs([])
  navigate('/')
}

export function closeActiveTab() {
  const path = location.pathname
  const id = path.match(/^\/c\/([^/]+)/)?.[1]
  if (id) {
    closeTab(id, path)
    return
  }
  shellWindow.__TAURI__?.window?.getCurrentWindow?.().close().catch(console.error)
}

function browserOpener(): ((url: string) => Promise<unknown>) | null {
  const tauri = shellWindow.__TAURI__
  const invoke = tauri?.core?.invoke
  if (shellWindow.__ROSCO_OPEN_EXTERNAL__ === true && typeof invoke === 'function') {
    return (url) => invoke('open_external', { url })
  }
  const openUrl = tauri?.opener?.openUrl
  return typeof openUrl === 'function' ? (url) => openUrl(url) : null
}

export function openExternal(url: string): boolean {
  if (!/^https?:/i.test(url)) return false
  const open = browserOpener()
  if (!open) return false
  open(url).catch(console.error)
  return true
}

export function initDesktopShell() {
  if (!isDesktopShell()) return
  initWindowFrame().catch(console.error)
  shellWindow.__TAURI__?.event?.listen?.('close-tab', closeActiveTab).catch(console.error)
  initAppMenu()
  syncViewMenu(NO_CANVAS)
  shellWindow.__TAURI__?.event
    ?.listen?.<unknown>('view-command', (e) => {
      if (isViewCommand(e.payload)) runViewCommand(e.payload)
    })
    .catch(console.error)
  document.addEventListener(
    'keydown',
    (e) => {
      const target = shellShortcutTarget(e, useTabs.getState().tabs)
      if (target === null) return
      e.preventDefault()
      if (target !== location.pathname) navigate(target)
    },
    true,
  )
  document.addEventListener('keydown', (e) => {
    if (pressedKey(e) !== 'w' || !(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey) return
    e.preventDefault()
    closeActiveTab()
  })
  document.addEventListener(
    'click',
    (e) => {
      const a = (e.target as Element | null)?.closest?.('a[target="_blank"]') as HTMLAnchorElement | null
      if (!a?.href || !/^https?:/i.test(a.href)) return
      e.preventDefault()
      if (openExternal(a.href)) return
      if (new URL(a.href).host !== location.host) location.assign(a.href)
    },
    true,
  )
}
