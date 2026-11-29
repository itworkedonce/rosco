export const PLUGIN_CONTRACT_VERSION = '1.0' as const

export interface PluginArtifactSummary {
  id: string
  name: string
  projection: 'web' | 'slides' | 'spec' | 'scratchpad'
  html: string
  width?: number
  height?: number
}

export interface PluginTokenEntry {
  name: string
  type: string
  value: string
  themes?: Record<string, string>
}

export interface PluginTokenDiff {
  added: Array<{ name: string; value: string }>
  edited: Array<{ name: string; baseValue: string; currentValue: string }>
  removed: Array<{ name: string; baseValue: string }>
  unused: string[]
  summary: string
}

export interface PluginMissingToken {
  tokenName: string
  artifactIds: string[]
  occurrences: number
  suggestions: Array<{ name: string; value: string; score: number }>
}

export interface PluginSessionContext {
  mode: 'local' | 'parallel' | 'live'
  branch: string | null
  roomId: string | null
  peerCount: number
  lastCheckpointAt: number | null
}

export interface PluginSelectionContext {
  frameId: string | null
  frameIds: string[]
  nodeIds: string[]
}

export interface PluginContext {
  selection: PluginSelectionContext
  artifacts: PluginArtifactSummary[]
  tokens: PluginTokenEntry[]
  tokenDiff: PluginTokenDiff
  missingTokens: PluginMissingToken[]
  session: PluginSessionContext
}

export type PluginPatch =
  | { type: 'update-token'; name: string; value: string; theme?: string; intent?: string }
  | {
      type: 'batch-patch'
      artifactId: string
      operations: Array<{
        id: string
        styles?: Record<string, string | number | null>
        attrs?: Record<string, string | null>
        text?: string
        html?: string
      }>
      intent: string
    }
  | { type: 'resolve-missing-tokens'; replacements: Record<string, string>; intent?: string }
  | { type: 'set-session-override'; css: string }
  | { type: 'session-checkpoint'; message?: string }
  | { type: 'set-viewport'; width: number; height: number; frameId?: string }
  | { type: 'open-missing-token-modal' }
  | { type: 'notify'; message: string }

export interface PluginCommand {
  id: string
  label: string
  description?: string
  run: (ctx: PluginContext) => PluginPatch[] | Promise<PluginPatch[]>
}

export interface PluginPanelResult {
  title?: string
  html: string
}

export interface SemanticCanvasPlugin {
  id: string
  name: string
  version: string
  contractVersion: '1.0'
  description?: string
  commands?: PluginCommand[]
  panel?: (ctx: PluginContext) => PluginPanelResult | string
}
