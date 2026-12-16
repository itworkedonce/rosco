export type ProjectionKind = 'web' | 'slides' | 'spec' | 'scratchpad'

export type WriteBackDisposition = 'CARRIED' | 'LOWERED' | 'REFUSED'

export interface RoscoRuntimeInfo {
  workspaceRoot: string
  port: number
  wsUrl: string
  previewBaseUrl: string
  pid: number
  startedAt: string
}

export interface DesignArtifact {
  id: string
  name: string
  projection: ProjectionKind
  htmlPath: string
  dataPath?: string
  sha256: string
  x?: number
  y?: number
  width?: number
  height?: number
}

export interface DomPatchOp {
  nodeId: string
  action: 'update_styles' | 'update_text' | 'set_attr' | 'insert_html' | 'delete_node' | 'set_position_mode'
  payload: Record<string, unknown>
}

export interface PatchTargetVerification {
  target: string
  resolvedSelector: string
  dataRoscoId?: string
  tag: string
  inlineStyle?: string
  snippet: string
  warnings?: string[]
}

export interface DomPatchResult {
  ok: boolean
  disposition: WriteBackDisposition
  reason?: string
  updatedFiles: string[]
  verification?: PatchTargetVerification[]
  diagnostics?: MutationDiagnostics
}

export interface BatchPatchOperation {
  id?: string
  op?: 'patch' | 'clone_artboard' | 'reorder_node' | 'duplicate_node'
  source?: string
  target?: string
  targetId?: string
  place?: 'before' | 'after' | 'inside'
  position?: { x: number; y: number }
  styles?: Record<string, string | number | null>
  attrs?: Record<string, string | null>
  html?: string
  text?: string
  delete?: boolean
  positionMode?: { mode: 'flow' | 'pinned'; x?: number; y?: number }
}

export interface TokenHint {
  property?: string
  rawValue: string
  suggestedToken: string
  tokenValue: string
  reason: string
}

export interface TokenDeltaSummary {
  added: string[]
  edited: string[]
  removed: string[]
  unused: string[]
  summary: string
}

export interface MutationDiagnostics {
  tokenHints?: TokenHint[]
  tokenDelta?: TokenDeltaSummary
  lintIssueCount?: number
  warnings?: string[]
}

export interface BatchPatchResult {
  ok: boolean
  disposition: WriteBackDisposition
  appliedCount: number
  failedIndex?: number
  failedNodeId?: string
  reason?: string
  updatedFiles: string[]
  clonedArtifacts?: Array<{
    source: string
    target: string
    x: number
    y: number
    width: number
    height: number
  }>
  durationMs?: number
  verification?: PatchTargetVerification[]
  diagnostics?: MutationDiagnostics
}

export interface LayoutIssue {
  nodeId: string
  kind: 'text_overflow' | 'horizontal_scroll' | 'zero_size' | 'offscreen'
  detail: string
}

export interface LayoutInspectionReport {
  artifactId: string
  source?: 'live-iframe' | 'headless-fallback'
  liveTimedOut?: boolean
  viewport: {
    width: number
    height: number
  }
  issues: LayoutIssue[]
  nodes: Array<{
    nodeId: string
    tag: string
    field?: string
    rect: {
      x: number
      y: number
      width: number
      height: number
    }
  }>
}

export interface ComputedBoundsNode {
  nodeId: string
  tag: string
  field?: string
  rect: {
    x: number
    y: number
    width: number
    height: number
  }
  scrollWidth: number
  clientWidth: number
  scrollHeight: number
  clientHeight: number
  horizontalOverflow: boolean
  computedStyles?: {
    display: string
    position: string
    color: string
    backgroundColor: string
    fontSize: string
    fontFamily: string
    overflowX: string
    overflowY: string
  }
}

export interface ComputedBoundsResult {
  artifactId: string
  source: 'live-iframe' | 'headless-fallback'
  liveTimedOut?: boolean
  viewport: {
    width: number
    height: number
  }
  horizontalOverflow: boolean
  nodes: ComputedBoundsNode[]
  issues: LayoutIssue[]
}

export const LOCAL_MCP_TOOLS = [
  'list_artifacts',
  'read_artifact',
  'write_html',
  'delete_artifact',
  'arrange_artifacts',
  'promote_to_artifact',
  'query_tokens',
  'update_token',
  'get_design_rules',
  'check_tokens',
  'patch_node',
  'batch_patch',
  'inspect_layout',
  'get_computed_bounds',
  'get_selection',
  'capture_screenshot',
  'get_plugin_contract',
  'list_plugins',
  'read_plugin',
  'write_plugin',
  'toggle_plugin',
  'get_ui_theme',
  'update_ui_theme',
] as const

export type LocalMcpToolName = (typeof LOCAL_MCP_TOOLS)[number]

export const DEFAULT_SCREENSHOT_DELAY_MS = 0
export const MAX_SCREENSHOT_DELAY_MS = 10_000

export interface CaptureScreenshotOptions {
  width?: number
  height?: number
  fullPage?: boolean
  selector?: string
  delayMs?: number
}

export function clampScreenshotDelayMs(delayMs?: number): number {
  if (typeof delayMs !== 'number' || !Number.isFinite(delayMs)) {
    return DEFAULT_SCREENSHOT_DELAY_MS
  }
  return Math.min(MAX_SCREENSHOT_DELAY_MS, Math.max(0, Math.round(delayMs)))
}
