export type ProjectionKind = 'web' | 'slides' | 'spec' | 'scratchpad'

export type WriteBackDisposition = 'CARRIED' | 'LOWERED' | 'REFUSED'

export interface DoopRuntimeInfo {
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
}

export interface DomPatchOp {
  nodeId: string
  action: 'update_styles' | 'update_text' | 'set_attr' | 'insert_html' | 'delete_node' | 'set_position_mode'
  payload: Record<string, unknown>
}

export interface DomPatchResult {
  ok: boolean
  disposition: WriteBackDisposition
  reason?: string
  updatedFiles: string[]
}

export interface LayoutIssue {
  nodeId: string
  kind: 'text_overflow' | 'horizontal_scroll' | 'zero_size' | 'offscreen'
  detail: string
}

export interface LayoutInspectionReport {
  artifactId: string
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

export const LOCAL_MCP_TOOLS = [
  'list_artifacts',
  'read_artifact',
  'write_html',
  'promote_to_artifact',
  'query_tokens',
  'update_token',
  'get_design_rules',
  'check_tokens',
  'patch_node',
  'inspect_layout',
  'get_selection',
  'capture_screenshot',
] as const

export type LocalMcpToolName = (typeof LOCAL_MCP_TOOLS)[number]
