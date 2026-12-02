export const PLUGIN_CONTRACT_VERSION = '1.0' as const

export interface PluginArtifactSummary {
  id: string
  name: string
  projection: 'web' | 'slides' | 'spec' | 'scratchpad'
  html: string
  x: number
  y: number
  width: number
  height: number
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

export interface PluginSelectedNode {
  frameId: string
  selector?: string
  nodeId?: string
  tag?: string
  field?: string
}

export interface PluginWorkspaceFile {
  path: string
  category: 'artboard' | 'token' | 'asset' | 'plugin' | 'doc'
  size: number
  lastModified: number
  gitStatus?: 'M' | 'U' | 'A' | 'D'
}

export interface PluginContext {
  artifacts: PluginArtifactSummary[]
  selectedNode: PluginSelectedNode | null
  selection: { frameId: string | null; frameIds: string[]; nodeIds: string[] }
  tokens: PluginTokenEntry[]
  tokenDiff: PluginTokenDiff
  missingTokens: PluginMissingToken[]
  workspaceFiles: PluginWorkspaceFile[]
  activePlugins: string[]
  session: {
    mode: 'local' | 'parallel' | 'live'
    branch: string | null
    roomId: string | null
    peerCount: number
    lastCheckpointAt: number | null
  }
  lastTelemetry: { batchPatchDurationMs?: number; lastEditedPath?: string; lastEditedAt?: number } | null
}

export interface BatchPatchOpInput {
  id?: string
  op?: 'patch' | 'clone_artboard'
  source?: string
  target?: string
  position?: { x: number; y: number }
  styles?: Record<string, string | number | null>
  attrs?: Record<string, string | null>
  html?: string
  text?: string
  delete?: boolean
  positionMode?: { mode: 'flow' | 'pinned'; x?: number; y?: number }
}

export interface PluginBridge {
  applyBatchPatch: (
    artifactId: string,
    operations: BatchPatchOpInput[],
    intent: string,
    position?: { x: number; y: number },
  ) => Promise<unknown>
  updateToken: (name: string, value: string, theme?: string) => Promise<unknown>
  setArtboardPosition: (frameId: string, x: number, y: number) => Promise<unknown>
  focusArtifact: (artifactId: string) => Promise<void>
  renderStageOverlay: (svgMarkup: string | null) => Promise<void>
  uploadAsset: (filename: string, mimeType: string, base64: string) => Promise<{ path: string; size: number }>
  fetchLocal: (
    url: string,
    init?: { method?: string; headers?: Record<string, string>; body?: string },
  ) => Promise<{ ok: boolean; status: number; body: string }>
  bundleModule: (entryPath: string) => Promise<{ ok: boolean; code?: string; error?: string }>
  notify: (message: string) => void
}

export type PluginPatch =
  | { type: 'update-token'; name: string; value: string; theme?: string; intent?: string }
  | {
      type: 'batch-patch'
      artifactId: string
      operations: BatchPatchOpInput[]
      intent: string
      position?: { x: number; y: number }
    }
  | { type: 'set-artboard-position'; frameId: string; x: number; y: number }
  | { type: 'focus-artifact'; artifactId: string }
  | { type: 'render-stage-overlay'; svg: string | null }
  | { type: 'upload-asset'; filename: string; mimeType: string; base64: string; targetArtifactId?: string }
  | { type: 'fetch-local'; url: string; method?: string }
  | { type: 'bundle-module'; entryPath: string }
  | { type: 'resolve-missing-tokens'; replacements: Record<string, string>; intent?: string }
  | { type: 'set-session-override'; css: string }
  | { type: 'session-checkpoint'; message?: string }
  | { type: 'git-branch'; name: string; useWorktree?: boolean }
  | { type: 'git-switch'; branch: string }
  | { type: 'git-push' }
  | { type: 'set-viewport'; width: number; height: number; frameId?: string }
  | { type: 'open-missing-token-modal' }
  | { type: 'notify'; message: string }

export interface PluginCommand {
  id: string
  label: string
  description?: string
  run: (ctx: PluginContext, bridge?: PluginBridge) => PluginPatch[] | Promise<PluginPatch[]>
}

export interface SemanticCanvasPlugin {
  id: string
  name: string
  version: string
  contractVersion: '1.0'
  category?: 'studio' | 'developer'
  description?: string
  commands?: PluginCommand[]
  panel?: (ctx: PluginContext, bridge?: PluginBridge) => { title?: string; html: string } | string
  hydrate?: (root: HTMLElement, ctx: PluginContext, bridge: PluginBridge) => void
}
