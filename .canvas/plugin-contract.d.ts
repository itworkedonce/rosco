export const PLUGIN_CONTRACT_VERSION = '1.0' as const
export type PluginZone = 'left' | 'right' | 'top-bar' | 'floating'
type XY = { x: number; y: number }
type Dict = Record<string, string>
type Target = { artifactId: string; nodeId?: string; selector?: string }
type Sug = { name: string; value: string; score: number }
type FetchInit = { method?: string; headers?: Dict; body?: string }
type Breadcrumb = { nodeId: string; tag: string; label: string }
type Proj = 'web' | 'slides' | 'spec' | 'scratchpad'
type Box = { x: number; y: number; width: number; height: number }
type NodeMeta = { name?: string; classes?: string[]; field?: string; text?: string }
type FileCat = 'artboard' | 'token' | 'asset' | 'plugin' | 'doc'
type GitSt = 'M' | 'U' | 'A' | 'D'
type TokenVal = { name: string; value: string }
type TokenEditDiff = { name: string; baseValue: string; currentValue: string }
type TokenRem = { name: string; baseValue: string }
type SessionMode = 'local' | 'parallel' | 'live'
type SessionInfo = {
  mode: SessionMode
  branch: string | null
  roomId: string | null
  peerCount: number
  lastCheckpointAt: number | null
}

export type PluginArtifactSummary = { id: string; name: string; projection: Proj; html: string } & Box
export type PluginDomNode = { id: string; tag: string; children?: PluginDomNode[] } & NodeMeta
export type PluginTokenUsageEntry = { count: number; targets: Target[] }
export type PluginTokenEntry = { name: string; type: string; value: string; themes?: Dict }
export type PluginTokenDiff = {
  added: TokenVal[]
  edited: TokenEditDiff[]
  removed: TokenRem[]
  unused: string[]
  summary: string
}
export type PluginMissingToken = { tokenName: string; artifactIds: string[]; occurrences: number; suggestions: Sug[] }
export type PluginSelectedNode = {
  frameId: string
  selector?: string
  nodeId?: string
  tag?: string
  idAttr?: string
} & NodeMeta & {
    attrs?: Dict
    inlineStyles?: Dict
    computedStyles?: Dict
    breadcrumb?: Breadcrumb[]
  }
export type PluginWorkspaceFile = {
  path: string
  category: FileCat
  size: number
  lastModified: number
  gitStatus?: GitSt
}

export interface PluginContext {
  artifacts: PluginArtifactSummary[]
  domTree: Record<string, PluginDomNode[]>
  selectedNode: PluginSelectedNode | null
  hoveredNode: { frameId: string; nodeId: string } | null
  selection: { frameId: string | null; frameIds: string[]; nodeIds: string[] }
  tokens: PluginTokenEntry[]
  tokenDiff: PluginTokenDiff
  tokenUsage: Record<string, PluginTokenUsageEntry>
  missingTokens: PluginMissingToken[]
  workspaceFiles: PluginWorkspaceFile[]
  activePlugins: string[]
  session: SessionInfo
  lastTelemetry: { batchPatchDurationMs?: number; lastEditedPath?: string; lastEditedAt?: number } | null
}

export interface BatchPatchOpInput {
  id?: string
  op?: 'patch' | 'clone_artboard' | 'reorder_node' | 'duplicate_node'
  source?: string
  target?: string
  targetId?: string
  place?: 'before' | 'after' | 'inside'
  position?: XY
  styles?: Record<string, string | number | null>
  attrs?: Record<string, string | null>
  html?: string
  text?: string
  delete?: boolean
  positionMode?: { mode: 'flow' | 'pinned'; x?: number; y?: number }
}

export interface PluginBridge {
  applyBatchPatch(id: string, ops: BatchPatchOpInput[], intent: string, pos?: XY): Promise<unknown>
  updateToken(name: string, value: string, theme?: string): Promise<unknown>
  createToken(input: { name: string; type: string; value: string; intent?: string }): Promise<unknown>
  renameToken(oldName: string, newName: string, intent?: string): Promise<unknown>
  deleteToken(name: string, intent?: string): Promise<unknown>
  setArtboardPosition(frameId: string, x: number, y: number): Promise<unknown>
  focusArtifact(artifactId: string): Promise<void>
  selectNode(frameId: string, nodeId?: string | null): Promise<void>
  hoverNode(frameId: string | null, nodeId?: string | null): Promise<void>
  renderStageOverlay(svgMarkup: string | null): Promise<void>
  uploadAsset(filename: string, mimeType: string, base64: string): Promise<{ path: string; size: number }>
  fetchLocal(url: string, init?: FetchInit): Promise<{ ok: boolean; status: number; body: string }>
  bundleModule(entryPath: string): Promise<{ ok: boolean; code?: string; error?: string }>
  notify(message: string): void
}

export type PluginPatch =
  | { type: 'update-token'; name: string; value: string; theme?: string; intent?: string }
  | { type: 'create-token'; name: string; tokenType: string; value: string; intent?: string }
  | { type: 'rename-token'; oldName: string; newName: string; intent?: string }
  | { type: 'delete-token'; name: string; intent?: string }
  | { type: 'batch-patch'; artifactId: string; operations: BatchPatchOpInput[]; intent: string; position?: XY }
  | { type: 'set-artboard-position'; frameId: string; x: number; y: number }
  | { type: 'create-frame'; name?: string; html?: string; width?: number; height?: number }
  | { type: 'delete-frame'; frameId: string }
  | { type: 'focus-artifact'; artifactId: string }
  | { type: 'select-node'; frameId: string; nodeId?: string | null }
  | { type: 'hover-node'; frameId: string | null; nodeId?: string | null }
  | { type: 'render-stage-overlay'; svg: string | null }
  | { type: 'upload-asset'; filename: string; mimeType: string; base64: string; targetArtifactId?: string }
  | { type: 'fetch-local'; url: string; method?: string }
  | { type: 'bundle-module'; entryPath: string }
  | { type: 'resolve-missing-tokens'; replacements: Dict; intent?: string }
  | { type: 'set-session-override'; css: string }
  | { type: 'session-checkpoint'; message?: string }
  | { type: 'git-branch'; name: string; useWorktree?: boolean }
  | { type: 'git-switch'; branch: string }
  | { type: 'git-push' }
  | { type: 'set-viewport'; width: number; height: number; frameId?: string }
  | { type: 'open-missing-token-modal' }
  | { type: 'notify'; message: string }

type CmdRun = (ctx: PluginContext, bridge?: PluginBridge) => PluginPatch[] | Promise<PluginPatch[]>
export type PluginCommand = { id: string; label: string; description?: string; run: CmdRun }

export interface SemanticCanvasPlugin {
  id: string
  name: string
  version: string
  contractVersion: '1.0'
  category?: 'studio' | 'developer'
  zone?: PluginZone
  description?: string
  commands?: PluginCommand[]
  panel?: (ctx: PluginContext, bridge?: PluginBridge) => { title?: string; html: string } | string
  hydrate?: (root: HTMLElement, ctx: PluginContext, bridge: PluginBridge) => void
}
