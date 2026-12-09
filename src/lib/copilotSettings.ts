import { useSyncExternalStore } from 'react'

export interface LocalCopilotSettings {
  endpoint: string
  model: string
}

export const COPILOT_SETTINGS_STORAGE_KEY = 'rosco:local-copilot'

const DEFAULTS: LocalCopilotSettings = {
  endpoint: 'http://127.0.0.1:11434/api/chat',
  model: 'llama3.2',
}

let unsaved: LocalCopilotSettings | null = null
let cached: { raw: string | null; settings: LocalCopilotSettings } | null = null
const listeners = new Set<() => void>()

export function readCopilotSettings(raw: string | null): LocalCopilotSettings {
  if (!raw) return DEFAULTS
  try {
    const parsed = JSON.parse(raw) as Partial<Record<keyof LocalCopilotSettings, unknown>>
    const endpoint =
      typeof parsed.endpoint === 'string' && parsed.endpoint.trim() ? parsed.endpoint.trim() : DEFAULTS.endpoint
    const model = typeof parsed.model === 'string' && parsed.model.trim() ? parsed.model.trim() : DEFAULTS.model
    return { endpoint, model }
  } catch {
    return DEFAULTS
  }
}

export function getCopilotSettings(): LocalCopilotSettings {
  if (unsaved) return unsaved
  let raw: string | null = null
  try {
    raw = localStorage.getItem(COPILOT_SETTINGS_STORAGE_KEY)
  } catch {
    /* storage unavailable: default stands */
  }
  if (cached?.raw !== raw) cached = { raw, settings: readCopilotSettings(raw) }
  return cached.settings
}

export function setCopilotSettings(patch: Partial<LocalCopilotSettings>): void {
  const prev = getCopilotSettings()
  const next: LocalCopilotSettings = {
    endpoint: patch.endpoint !== undefined ? patch.endpoint.trim() || DEFAULTS.endpoint : prev.endpoint,
    model: patch.model !== undefined ? patch.model.trim() || DEFAULTS.model : prev.model,
  }
  try {
    localStorage.setItem(COPILOT_SETTINGS_STORAGE_KEY, JSON.stringify(next))
    unsaved = null
  } catch {
    unsaved = next
  }
  listeners.forEach((listener) => listener())
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  const onStorage = (e: StorageEvent) => {
    if (e.key !== COPILOT_SETTINGS_STORAGE_KEY) return
    unsaved = null
    listener()
  }
  window.addEventListener('storage', onStorage)
  return () => {
    listeners.delete(listener)
    window.removeEventListener('storage', onStorage)
  }
}

export function useCopilotSettings(): LocalCopilotSettings {
  return useSyncExternalStore(subscribe, getCopilotSettings)
}
