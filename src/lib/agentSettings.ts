import { useSyncExternalStore } from 'react'
import { setCopilotSettings } from './copilotSettings'

export type AgentProviderId =
  'agy' | 'ollama' | 'lmstudio' | 'openai' | 'anthropic' | 'gemini' | 'openrouter' | 'custom'

export interface AgentProviderProfile {
  endpoint: string
  model: string
  apiKey: string
}

export interface AgentProviderMeta {
  id: AgentProviderId
  label: string
  description: string
  kind?: 'endpoint' | 'cli'
  cliHarness?: 'agy'
  loopback: boolean
  requiresKey: boolean
  defaultEndpoint: string
  defaultModel: string
  presets: readonly string[]
}

export const AGENT_PROVIDERS: readonly AgentProviderMeta[] = [
  {
    id: 'agy',
    label: 'Antigravity CLI (agy)',
    description: 'Seamless local CLI harness using your installed agy binary — no API key or endpoint URL needed.',
    kind: 'cli',
    cliHarness: 'agy',
    loopback: true,
    requiresKey: false,
    defaultEndpoint: 'cli://agy',
    defaultModel: 'gemini-4-hydrogen-low',
    presets: [
      'gemini-4-hydrogen-low',
      'gemini-4-hydrogen-medium',
      'gemini-4-hydrogen-high',
      'gemini-4-carbon-medium',
      'gemini-4-neon-medium',
      'claude-sonnet-5-5-medium',
    ],
  },
  {
    id: 'ollama',
    label: 'Ollama (Local)',
    description: 'Zero-key loopback inference via local Ollama daemon.',
    loopback: true,
    requiresKey: false,
    defaultEndpoint: 'http://127.0.0.1:11434/api/chat',
    defaultModel: 'llama3.2',
    presets: ['llama3.2', 'qwen2.5-coder:7b', 'deepseek-r1:8b', 'mistral'],
  },
  {
    id: 'lmstudio',
    label: 'LM Studio (Local)',
    description: 'OpenAI-compatible loopback server on port 1234.',
    loopback: true,
    requiresKey: false,
    defaultEndpoint: 'http://127.0.0.1:1234/v1/chat/completions',
    defaultModel: 'local-model',
    presets: ['local-model', 'qwen2.5-coder-7b-instruct', 'llama-3.2-3b-instruct'],
  },
  {
    id: 'openai',
    label: 'OpenAI',
    description: 'Direct OpenAI chat completions using your browser-local API key.',
    loopback: false,
    requiresKey: true,
    defaultEndpoint: 'https://api.openai.com/v1/chat/completions',
    defaultModel: 'gpt-4o-mini',
    presets: ['gpt-4o-mini', 'gpt-4o', 'o3-mini'],
  },
  {
    id: 'anthropic',
    label: 'Anthropic',
    description: 'Direct Claude Messages API using your browser-local API key.',
    loopback: false,
    requiresKey: true,
    defaultEndpoint: 'https://api.anthropic.com/v1/messages',
    defaultModel: 'claude-3-5-sonnet-latest',
    presets: ['claude-3-5-sonnet-latest', 'claude-3-7-sonnet-latest', 'claude-3-5-haiku-latest'],
  },
  {
    id: 'gemini',
    label: 'Google Gemini',
    description: 'Gemini OpenAI-compatible endpoint with your browser-local API key.',
    loopback: false,
    requiresKey: true,
    defaultEndpoint: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
    defaultModel: 'gemini-2.5-flash',
    presets: ['gemini-2.5-flash', 'gemini-2.5-pro'],
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    description: 'Multi-model routing via OpenRouter with your browser-local API key.',
    loopback: false,
    requiresKey: true,
    defaultEndpoint: 'https://openrouter.ai/api/v1/chat/completions',
    defaultModel: 'anthropic/claude-3.5-sonnet',
    presets: ['anthropic/claude-3.5-sonnet', 'openai/gpt-4o-mini', 'google/gemini-2.5-flash'],
  },
  {
    id: 'custom',
    label: 'Custom Endpoint',
    description: 'Any OpenAI-compatible local or remote chat completions endpoint.',
    loopback: false,
    requiresKey: false,
    defaultEndpoint: 'http://127.0.0.1:11434/api/chat',
    defaultModel: 'custom-model',
    presets: [],
  },
]

export interface AgentSettingsState {
  activeProvider: AgentProviderId
  providers: Record<AgentProviderId, AgentProviderProfile>
}

export const AGENT_SETTINGS_STORAGE_KEY = 'rosco:agent-settings'

function buildDefaultProviders(): Record<AgentProviderId, AgentProviderProfile> {
  const out = {} as Record<AgentProviderId, AgentProviderProfile>
  for (const meta of AGENT_PROVIDERS) {
    out[meta.id] = {
      endpoint: meta.defaultEndpoint,
      model: meta.defaultModel,
      apiKey: '',
    }
  }
  return out
}

const DEFAULTS: AgentSettingsState = {
  activeProvider: 'ollama',
  providers: buildDefaultProviders(),
}

let unsaved: AgentSettingsState | null = null
let cached: { raw: string | null; state: AgentSettingsState } | null = null
const listeners = new Set<() => void>()

function isProviderId(val: unknown): val is AgentProviderId {
  return typeof val === 'string' && AGENT_PROVIDERS.some((p) => p.id === val)
}

export function readAgentSettings(raw: string | null): AgentSettingsState {
  if (!raw) return DEFAULTS
  try {
    const parsed = JSON.parse(raw) as Partial<AgentSettingsState>
    const activeProvider = isProviderId(parsed.activeProvider) ? parsed.activeProvider : DEFAULTS.activeProvider
    const defaults = buildDefaultProviders()
    if (parsed.providers && typeof parsed.providers === 'object') {
      for (const meta of AGENT_PROVIDERS) {
        const saved = parsed.providers[meta.id]
        if (!saved || typeof saved !== 'object') continue
        defaults[meta.id] = {
          endpoint:
            typeof saved.endpoint === 'string' && saved.endpoint.trim() ? saved.endpoint.trim() : meta.defaultEndpoint,
          model: typeof saved.model === 'string' && saved.model.trim() ? saved.model.trim() : meta.defaultModel,
          apiKey: typeof saved.apiKey === 'string' ? saved.apiKey : '',
        }
      }
    }
    return { activeProvider, providers: defaults }
  } catch {
    return DEFAULTS
  }
}

export function getAgentSettings(): AgentSettingsState {
  if (unsaved) return unsaved
  let raw: string | null = null
  try {
    raw = localStorage.getItem(AGENT_SETTINGS_STORAGE_KEY)
  } catch {
    /* storage unavailable */
  }
  if (cached?.raw !== raw) cached = { raw, state: readAgentSettings(raw) }
  return cached.state
}

function saveAgentSettings(next: AgentSettingsState): void {
  try {
    const serialized = JSON.stringify(next)
    localStorage.setItem(AGENT_SETTINGS_STORAGE_KEY, serialized)
    cached = { raw: serialized, state: next }
    unsaved = null
  } catch {
    unsaved = next
  }
  const active = next.providers[next.activeProvider]
  setCopilotSettings({ endpoint: active.endpoint, model: active.model })
  listeners.forEach((fn) => fn())
}

export function setActiveAgentProvider(provider: AgentProviderId): void {
  const prev = getAgentSettings()
  saveAgentSettings({
    ...prev,
    activeProvider: provider,
  })
}

export function updateAgentProviderProfile(provider: AgentProviderId, patch: Partial<AgentProviderProfile>): void {
  const prev = getAgentSettings()
  const cur = prev.providers[provider]
  const meta = AGENT_PROVIDERS.find((p) => p.id === provider)!
  const updated: AgentProviderProfile = {
    endpoint: patch.endpoint !== undefined ? patch.endpoint.trim() || meta.defaultEndpoint : cur.endpoint,
    model: patch.model !== undefined ? patch.model.trim() || meta.defaultModel : cur.model,
    apiKey: patch.apiKey !== undefined ? patch.apiKey : cur.apiKey,
  }
  saveAgentSettings({
    ...prev,
    providers: {
      ...prev.providers,
      [provider]: updated,
    },
  })
}

export function resetAgentProviderProfile(provider: AgentProviderId): void {
  const meta = AGENT_PROVIDERS.find((p) => p.id === provider)!
  updateAgentProviderProfile(provider, {
    endpoint: meta.defaultEndpoint,
    model: meta.defaultModel,
    apiKey: '',
  })
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  const onStorage = (e: StorageEvent) => {
    if (e.key !== AGENT_SETTINGS_STORAGE_KEY) return
    unsaved = null
    listener()
  }
  window.addEventListener('storage', onStorage)
  return () => {
    listeners.delete(listener)
    window.removeEventListener('storage', onStorage)
  }
}

export function useAgentSettings(): AgentSettingsState {
  return useSyncExternalStore(subscribe, getAgentSettings)
}
