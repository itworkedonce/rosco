import type { CallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js'
import {
  LOCAL_MCP_TOOLS,
  MAX_SCREENSHOT_DELAY_MS,
  type BatchPatchOperation,
  type DomPatchOp,
  type LocalMcpToolName,
} from '../../local-contracts/src/index.ts'
import { TOKEN_TYPES, isTokenType, type TokenType } from '../../../shared/designTokens.ts'
import type { LocalMcpBridge } from './bridge.ts'
import { PLUGIN_TOOL_REGISTRY } from './tools/plugins.ts'

export interface ToolInputSchema {
  [x: string]: unknown
  type: 'object'
  properties: Record<string, object>
  required?: string[]
  additionalProperties: false
}

export interface ToolDefinition {
  name: LocalMcpToolName
  description: string
  inputSchema: ToolInputSchema
  handler: (args: Record<string, unknown>, bridge: LocalMcpBridge) => Promise<CallToolResult>
}

const PATCH_ACTIONS: readonly DomPatchOp['action'][] = [
  'update_styles',
  'update_text',
  'set_attr',
  'insert_html',
  'delete_node',
  'set_position_mode',
]

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function jsonTextResult(payload: unknown): CallToolResult {
  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify(payload, null, 2),
      },
    ],
  }
}

function errorResult(message: string): CallToolResult {
  return {
    isError: true,
    content: [
      {
        type: 'text',
        text: JSON.stringify({ error: message }),
      },
    ],
  }
}

function requireString(args: Record<string, unknown>, key: string): string {
  const val = args[key]
  if (typeof val !== 'string' || !val.trim()) {
    throw new Error(`Parameter "${key}" must be a non-empty string.`)
  }
  return val
}

function optionalString(args: Record<string, unknown>, key: string): string | undefined {
  const val = args[key]
  if (val === undefined) return undefined
  if (typeof val !== 'string') {
    throw new Error(`Parameter "${key}" must be a string.`)
  }
  return val
}

function optionalNumber(args: Record<string, unknown>, key: string): number | undefined {
  const val = args[key]
  if (val === undefined) return undefined
  if (typeof val !== 'number' || !Number.isFinite(val)) {
    throw new Error(`Parameter "${key}" must be a finite number.`)
  }
  return val
}

function optionalBoolean(args: Record<string, unknown>, key: string): boolean | undefined {
  const val = args[key]
  if (val === undefined) return undefined
  if (typeof val !== 'boolean') {
    throw new Error(`Parameter "${key}" must be a boolean.`)
  }
  return val
}

function optionalTokenType(args: Record<string, unknown>, key: string): TokenType | undefined {
  const val = optionalString(args, key)
  if (val === undefined) return undefined
  if (!isTokenType(val)) {
    throw new Error(`Parameter "${key}" must be one of: ${TOKEN_TYPES.join(', ')}.`)
  }
  return val
}

export const TOOL_REGISTRY: Record<LocalMcpToolName, ToolDefinition> = {
  list_artifacts: {
    name: 'list_artifacts',
    description:
      'List all HTML5 design artifacts in design-system/artifacts/ along with their projections, paths, and sibling .data.yaml links.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
    handler: async (_args, bridge) => {
      const result = await bridge.listArtifacts()
      return jsonTextResult(result)
    },
  },

  read_artifact: {
    name: 'read_artifact',
    description:
      'Read a design artifact by id, returning its metadata, raw HTML5 source, parsed sibling .data.yaml (if any), and token summary.',
    inputSchema: {
      type: 'object',
      properties: {
        id: {
          type: 'string',
          description: 'Artifact id without .html extension (e.g. "welcome" or "pricing.web").',
        },
      },
      required: ['id'],
      additionalProperties: false,
    },
    handler: async (args, bridge) => {
      const id = requireString(args, 'id')
      const result = await bridge.readArtifact(id)
      return jsonTextResult(result)
    },
  },

  write_html: {
    name: 'write_html',
    description:
      'Write or update a pure HTML5 artifact in design-system/artifacts/ after validating against DSL, Shadow DOM, numeric data-field, and non-leaf data-field guardrails.',
    inputSchema: {
      type: 'object',
      properties: {
        artifactId: {
          type: 'string',
          description: 'Target artifact id without .html extension (e.g. "hero.scratchpad" or "pricing.web").',
        },
        html: {
          type: 'string',
          description: 'Complete pure HTML5 document string.',
        },
        intent: {
          type: 'string',
          description: 'Short label summarizing this edit for one-click AI undo (e.g. "Create pricing scratchpad").',
        },
        width: {
          type: 'number',
          description: 'Optional artboard width in pixels (e.g. 390 for iPhone, 1280 for desktop).',
        },
        height: {
          type: 'number',
          description: 'Optional artboard height in pixels (e.g. 844 for iPhone, 800 for desktop).',
        },
      },
      required: ['artifactId', 'html', 'intent'],
      additionalProperties: false,
    },
    handler: async (args, bridge) => {
      const artifactId = requireString(args, 'artifactId')
      const html = requireString(args, 'html')
      const intent = requireString(args, 'intent')
      const width =
        typeof args.width === 'number' && Number.isFinite(args.width) && args.width > 0 ? args.width : undefined
      const height =
        typeof args.height === 'number' && Number.isFinite(args.height) && args.height > 0 ? args.height : undefined
      const result = await bridge.writeHtml(artifactId, html, intent, width || height ? { width, height } : undefined)
      return jsonTextResult(result)
    },
  },

  delete_artifact: {
    name: 'delete_artifact',
    description:
      'Delete an HTML5 artboard/artifact from design-system/artifacts/ and remove it from .canvas/layout.json with one-click AI undo rollback.',
    inputSchema: {
      type: 'object',
      properties: {
        artifactId: {
          type: 'string',
          description: 'Target artifact id without .html extension (e.g. "koto-proposal" or "pricing.web").',
        },
        intent: {
          type: 'string',
          description:
            'Short label summarizing this deletion for one-click AI undo (e.g. "Delete koto-proposal artboard").',
        },
      },
      required: ['artifactId', 'intent'],
      additionalProperties: false,
    },
    handler: async (args, bridge) => {
      const artifactId = requireString(args, 'artifactId')
      const intent = requireString(args, 'intent')
      const result = await bridge.deleteArtifact(artifactId, intent)
      return jsonTextResult(result)
    },
  },

  arrange_artifacts: {
    name: 'arrange_artifacts',
    description:
      'Rearrange artboards on the canvas into a neat grid, horizontal row, vertical column, or custom (x, y) positions. Writes atomically to .canvas/layout.json with one-click AI undo.',
    inputSchema: {
      type: 'object',
      properties: {
        mode: {
          type: 'string',
          enum: ['grid', 'row', 'column', 'positions'],
          description:
            'Layout mode: "grid" (multi-row grid), "row" (single horizontal strip), "column" (vertical stack), or "positions" (explicit x/y coordinates).',
        },
        artifactIds: {
          type: 'array',
          items: { type: 'string' },
          description:
            'Optional ordered subset of artifact ids to rearrange (defaults to all artboards on the canvas).',
        },
        columns: {
          type: 'number',
          description: 'Optional column count when mode is "grid" (defaults to balanced sqrt grid, max 4).',
        },
        gap: {
          type: 'number',
          description: 'Optional spacing between artboards in canvas pixels (defaults to 80).',
        },
        positions: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              artifactId: { type: 'string' },
              x: { type: 'number' },
              y: { type: 'number' },
            },
            required: ['artifactId', 'x', 'y'],
            additionalProperties: false,
          },
          description: 'Explicit { artifactId, x, y } targets when mode is "positions".',
        },
        intent: {
          type: 'string',
          description:
            'Short label summarizing this layout change for one-click AI undo (e.g. "Arrange artboards in 3-column grid").',
        },
      },
      required: ['mode', 'intent'],
      additionalProperties: false,
    },
    handler: async (args, bridge) => {
      const rawMode = requireString(args, 'mode')
      if (rawMode !== 'grid' && rawMode !== 'row' && rawMode !== 'column' && rawMode !== 'positions') {
        throw new Error('mode must be one of "grid", "row", "column", or "positions".')
      }
      const intent = requireString(args, 'intent')
      const artifactIds = Array.isArray(args.artifactIds)
        ? args.artifactIds.filter((v): v is string => typeof v === 'string' && v.trim().length > 0).map((v) => v.trim())
        : undefined
      const columns =
        typeof args.columns === 'number' && Number.isFinite(args.columns) && args.columns >= 1
          ? args.columns
          : undefined
      const gap = typeof args.gap === 'number' && Number.isFinite(args.gap) && args.gap >= 0 ? args.gap : undefined
      const positions = Array.isArray(args.positions)
        ? args.positions
            .filter((p): p is Record<string, unknown> => typeof p === 'object' && p !== null)
            .map((p) => ({
              artifactId: typeof p.artifactId === 'string' ? p.artifactId.trim() : '',
              x: typeof p.x === 'number' ? p.x : Number.NaN,
              y: typeof p.y === 'number' ? p.y : Number.NaN,
            }))
            .filter((p) => p.artifactId.length > 0 && Number.isFinite(p.x) && Number.isFinite(p.y))
        : undefined
      if (rawMode === 'positions' && (!positions || positions.length === 0)) {
        throw new Error('positions array with { artifactId, x, y } is required when mode is "positions".')
      }
      const result = await bridge.arrangeArtifacts({
        mode: rawMode,
        ...(artifactIds ? { artifactIds } : {}),
        ...(columns !== undefined ? { columns } : {}),
        ...(gap !== undefined ? { gap } : {}),
        ...(positions ? { positions } : {}),
        intent,
      })
      return jsonTextResult(result)
    },
  },

  promote_to_artifact: {
    name: 'promote_to_artifact',
    description:
      'Promote a scratchpad artifact or create a multi-projection artifact family (<name>.web.html, <name>.slides.html, <name>.spec.html) backed by an optional keyed <name>.data.yaml.',
    inputSchema: {
      type: 'object',
      properties: {
        sourceId: {
          type: 'string',
          description: 'Optional existing artifact id (such as a .scratchpad) to promote.',
        },
        name: {
          type: 'string',
          description: 'Base family name (e.g. "pricing-card"). Required if sourceId is omitted.',
        },
        projections: {
          type: 'array',
          items: { type: 'string', enum: ['web', 'slides', 'spec'] },
          description: 'Target projections to write (defaults to ["web", "slides"]).',
        },
        data: {
          type: 'object',
          description: 'Optional keyed YAML data map (numeric array indices/arrays forbidden).',
          additionalProperties: true,
        },
        htmlByProjection: {
          type: 'object',
          description: 'Optional map from projection ("web" | "slides" | "spec") to HTML5 content.',
          additionalProperties: { type: 'string' },
        },
        intent: {
          type: 'string',
          description: 'Short label summarizing this promotion for one-click AI undo.',
        },
      },
      required: ['intent'],
      additionalProperties: false,
    },
    handler: async (args, bridge) => {
      const sourceId = optionalString(args, 'sourceId')
      const name = optionalString(args, 'name')
      const intent = requireString(args, 'intent')

      let projections: Array<'web' | 'slides' | 'spec'> | undefined
      if (args.projections !== undefined) {
        if (!Array.isArray(args.projections)) {
          throw new Error('Parameter "projections" must be an array of "web" | "slides" | "spec".')
        }
        projections = args.projections.map((item) => {
          if (item !== 'web' && item !== 'slides' && item !== 'spec') {
            throw new Error(`Invalid projection "${String(item)}". Expected "web", "slides", or "spec".`)
          }
          return item
        })
      }

      let data: Record<string, unknown> | undefined
      if (args.data !== undefined) {
        if (!isPlainObject(args.data)) {
          throw new Error('Parameter "data" must be a keyed mapping object.')
        }
        data = args.data
      }

      let htmlByProjection: Partial<Record<'web' | 'slides' | 'spec', string>> | undefined
      if (args.htmlByProjection !== undefined) {
        if (!isPlainObject(args.htmlByProjection)) {
          throw new Error('Parameter "htmlByProjection" must be an object mapping projection to HTML string.')
        }
        const map: Partial<Record<'web' | 'slides' | 'spec', string>> = {}
        for (const [k, v] of Object.entries(args.htmlByProjection)) {
          if (k !== 'web' && k !== 'slides' && k !== 'spec') {
            throw new Error(`Invalid htmlByProjection key "${k}". Expected "web", "slides", or "spec".`)
          }
          if (typeof v !== 'string') {
            throw new Error(`htmlByProjection.${k} must be a string.`)
          }
          map[k] = v
        }
        htmlByProjection = map
      }

      const result = await bridge.promoteToArtifact({
        ...(sourceId !== undefined ? { sourceId } : {}),
        ...(name !== undefined ? { name } : {}),
        ...(projections !== undefined ? { projections } : {}),
        ...(data !== undefined ? { data } : {}),
        ...(htmlByProjection !== undefined ? { htmlByProjection } : {}),
        intent,
      })
      return jsonTextResult(result)
    },
  },

  query_tokens: {
    name: 'query_tokens',
    description:
      'Query design tokens from design-system/tokens.css (and live canvas), with optional type, theme, and name/query filters.',
    inputSchema: {
      type: 'object',
      properties: {
        type: {
          type: 'string',
          enum: [...TOKEN_TYPES],
          description: 'Filter tokens by TokenType.',
        },
        theme: {
          type: 'string',
          description: 'Filter tokens having an override for this theme name (e.g. "dark").',
        },
        query: {
          type: 'string',
          description: 'Filter by glob pattern (e.g. "--color-*") or case-insensitive substring.',
        },
      },
      additionalProperties: false,
    },
    handler: async (args, bridge) => {
      const type = optionalTokenType(args, 'type')
      const theme = optionalString(args, 'theme')
      const query = optionalString(args, 'query')
      const result = await bridge.queryTokens({
        ...(type !== undefined ? { type } : {}),
        ...(theme !== undefined ? { theme } : {}),
        ...(query !== undefined ? { query } : {}),
      })
      return jsonTextResult(result)
    },
  },

  update_token: {
    name: 'update_token',
    description:
      'Create or update a CSS custom property token in design-system/tokens.css (and live canvas if running).',
    inputSchema: {
      type: 'object',
      properties: {
        name: {
          type: 'string',
          description: 'CSS custom property name (e.g. "--color-primary").',
        },
        value: {
          type: 'string',
          description: 'CSS value or var(--other) alias.',
        },
        theme: {
          type: 'string',
          description: 'Optional theme name (e.g. "dark"); omit for :root default.',
        },
        type: {
          type: 'string',
          enum: [...TOKEN_TYPES],
          description: 'Optional explicit TokenType when creating a new token.',
        },
        description: {
          type: 'string',
          description: 'Optional human-readable token description.',
        },
        intent: {
          type: 'string',
          description: 'Short label summarizing this token change for one-click AI undo.',
        },
      },
      required: ['name', 'value', 'intent'],
      additionalProperties: false,
    },
    handler: async (args, bridge) => {
      const name = requireString(args, 'name')
      const value = requireString(args, 'value')
      const theme = optionalString(args, 'theme')
      const type = optionalTokenType(args, 'type')
      const description = optionalString(args, 'description')
      const intent = requireString(args, 'intent')
      const result = await bridge.updateToken({
        name,
        value,
        intent,
        ...(theme !== undefined ? { theme } : {}),
        ...(type !== undefined ? { type } : {}),
        ...(description !== undefined ? { description } : {}),
      })
      return jsonTextResult(result)
    },
  },

  get_design_rules: {
    name: 'get_design_rules',
    description: 'Return the repository design system rules from design-system/DESIGN.md.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
    handler: async (_args, bridge) => {
      const result = bridge.getDesignRules()
      return jsonTextResult(result)
    },
  },

  check_tokens: {
    name: 'check_tokens',
    description:
      'Lint an artifact against design-system/tokens.css and guardrails (hardcoded colors, hardcoded spacing/radii, forbidden syntax, invalid data-field).',
    inputSchema: {
      type: 'object',
      properties: {
        artifactId: {
          type: 'string',
          description: 'Artifact id without .html extension.',
        },
      },
      required: ['artifactId'],
      additionalProperties: false,
    },
    handler: async (args, bridge) => {
      const artifactId = requireString(args, 'artifactId')
      const result = bridge.checkTokens(artifactId)
      return jsonTextResult(result)
    },
  },

  patch_node: {
    name: 'patch_node',
    description:
      'Apply a semantic DomPatchOp to a node identified by data-rosco-id or CSS selector path (e.g. "body" or "body > div:nth-of-type(1)") inside an artifact. Returns updated verification snippet and any shadowing/override warnings.',
    inputSchema: {
      type: 'object',
      properties: {
        artifactId: {
          type: 'string',
          description: 'Target artifact id without .html extension.',
        },
        nodeId: {
          type: 'string',
          description: 'Target element data-rosco-id value, "body", or CSS selector path.',
        },
        action: {
          type: 'string',
          enum: [...PATCH_ACTIONS],
          description: 'Patch action to perform.',
        },
        payload: {
          type: 'object',
          description: 'Action-specific payload object.',
          additionalProperties: true,
        },
        intent: {
          type: 'string',
          description: 'Short label summarizing this DOM patch for one-click AI undo.',
        },
      },
      required: ['artifactId', 'nodeId', 'action', 'payload', 'intent'],
      additionalProperties: false,
    },
    handler: async (args, bridge) => {
      const artifactId = requireString(args, 'artifactId')
      const nodeId = requireString(args, 'nodeId')
      const action = requireString(args, 'action')
      const intent = requireString(args, 'intent')
      if (!(PATCH_ACTIONS as readonly string[]).includes(action)) {
        throw new Error(`Invalid action "${action}". Expected one of: ${PATCH_ACTIONS.join(', ')}.`)
      }
      if (!isPlainObject(args.payload)) {
        throw new Error('Parameter "payload" must be a plain object.')
      }
      const result = await bridge.patchNode(
        artifactId,
        {
          nodeId,
          action: action as DomPatchOp['action'],
          payload: args.payload,
        },
        intent,
      )
      return jsonTextResult(result)
    },
  },

  batch_patch: {
    name: 'batch_patch',
    description:
      'Transactionally apply DOM operations (targeting data-rosco-id, "body", or CSS selector paths) and/or clone_artboard / spatial position updates in a single atomic batch. Returns post-edit verification snippets and any shadowing/override warnings.',
    inputSchema: {
      type: 'object',
      properties: {
        artifactId: {
          type: 'string',
          description: 'Target artifact id without .html extension (optional when operations includes clone_artboard).',
        },
        position: {
          type: 'object',
          description: 'Optional artboard stage coordinates { x, y }.',
          properties: {
            x: { type: 'number' },
            y: { type: 'number' },
          },
          required: ['x', 'y'],
          additionalProperties: false,
        },
        operations: {
          type: 'array',
          minItems: 1,
          description: 'Ordered array of DOM mutations or clone_artboard operations to apply transactionally.',
          items: {
            type: 'object',
            properties: {
              op: { type: 'string', enum: ['patch', 'clone_artboard', 'reorder_node', 'duplicate_node'] },
              id: {
                type: 'string',
                description: 'Target element data-rosco-id, "body", or CSS selector path (for DOM patch operations).',
              },
              source: { type: 'string', description: 'Source artifact id for clone_artboard.' },
              target: { type: 'string', description: 'New target artifact id for clone_artboard.' },
              position: {
                type: 'object',
                properties: {
                  x: { type: 'number' },
                  y: { type: 'number' },
                },
                required: ['x', 'y'],
                additionalProperties: false,
              },
              styles: { type: 'object', additionalProperties: true },
              attrs: { type: 'object', additionalProperties: true },
              html: { type: 'string' },
              text: { type: 'string' },
              delete: { type: 'boolean' },
              positionMode: {
                type: 'object',
                properties: {
                  mode: { type: 'string', enum: ['flow', 'pinned'] },
                  x: { type: 'number' },
                  y: { type: 'number' },
                },
                required: ['mode'],
                additionalProperties: false,
              },
            },
            additionalProperties: false,
          },
        },
        intent: {
          type: 'string',
          description: 'Required short label summarizing this batch edit for one-click AI undo.',
        },
      },
      required: ['operations', 'intent'],
      additionalProperties: false,
    },
    handler: async (args, bridge) => {
      const artifactId = optionalString(args, 'artifactId')
      const intent = requireString(args, 'intent')
      let position: { x: number; y: number } | undefined
      if (args.position !== undefined) {
        if (!isPlainObject(args.position)) {
          throw new Error('Parameter "position" must be an object with numeric { x, y }.')
        }
        const px = args.position.x
        const py = args.position.y
        if (typeof px !== 'number' || !Number.isFinite(px) || typeof py !== 'number' || !Number.isFinite(py)) {
          throw new Error('Parameter "position" requires finite numeric x and y.')
        }
        position = { x: px, y: py }
      }
      if (!Array.isArray(args.operations) || args.operations.length === 0) {
        throw new Error('Parameter "operations" must be a non-empty array.')
      }
      const operations = args.operations.map((rawOp, idx) => {
        if (!isPlainObject(rawOp)) {
          throw new Error(`Operation at index ${idx} must be an object.`)
        }
        return rawOp as unknown as BatchPatchOperation
      })
      const result = await bridge.batchPatch(artifactId, operations, intent, position)
      return {
        ...(result.ok ? {} : { isError: true }),
        content: [
          {
            type: 'text',
            text: JSON.stringify(result, null, 2),
          },
        ],
      }
    },
  },

  get_computed_bounds: {
    name: 'get_computed_bounds',
    description:
      'Read real computed bounding boxes, scrollWidth/clientWidth, and horizontalOverflow from the live canvas iframe over WebSocket (100ms timeout) with lazy headless fallback.',
    inputSchema: {
      type: 'object',
      properties: {
        artifactId: {
          type: 'string',
          description: 'Artifact id without .html extension.',
        },
        width: {
          type: 'number',
          description: 'Viewport width in CSS pixels for headless fallback (default 1280).',
        },
        height: {
          type: 'number',
          description: 'Viewport height in CSS pixels for headless fallback (default 800).',
        },
      },
      required: ['artifactId'],
      additionalProperties: false,
    },
    handler: async (args, bridge) => {
      const artifactId = requireString(args, 'artifactId')
      const width = optionalNumber(args, 'width')
      const height = optionalNumber(args, 'height')
      const result = await bridge.getComputedBounds(
        artifactId,
        width !== undefined || height !== undefined
          ? { ...(width !== undefined ? { width } : {}), ...(height !== undefined ? { height } : {}) }
          : undefined,
      )
      return jsonTextResult(result)
    },
  },

  get_selection: {
    name: 'get_selection',
    description: 'Return the currently selected frame(s) and data-rosco-id node(s) from the live Semantic Canvas UI.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
    handler: async (_args, bridge) => {
      const result = await bridge.getSelection()
      return jsonTextResult(result)
    },
  },

  inspect_layout: {
    name: 'inspect_layout',
    description:
      'Render an artifact in headless Chromium at the requested viewport and return bounding boxes plus detected layout issues (text_overflow, horizontal_scroll, zero_size, offscreen).',
    inputSchema: {
      type: 'object',
      properties: {
        artifactId: {
          type: 'string',
          description: 'Artifact id without .html extension.',
        },
        width: {
          type: 'number',
          description: 'Viewport width in CSS pixels (default 1280).',
        },
        height: {
          type: 'number',
          description: 'Viewport height in CSS pixels (default 800).',
        },
      },
      required: ['artifactId'],
      additionalProperties: false,
    },
    handler: async (args, bridge) => {
      const artifactId = requireString(args, 'artifactId')
      const width = optionalNumber(args, 'width')
      const height = optionalNumber(args, 'height')
      const result = await bridge.inspectLayout(
        artifactId,
        width !== undefined || height !== undefined
          ? { ...(width !== undefined ? { width } : {}), ...(height !== undefined ? { height } : {}) }
          : undefined,
      )
      return jsonTextResult(result)
    },
  },

  capture_screenshot: {
    name: 'capture_screenshot',
    description:
      'Render an artifact in headless Chromium and return a PNG screenshot image content block along with metadata.',
    inputSchema: {
      type: 'object',
      properties: {
        artifactId: {
          type: 'string',
          description: 'Artifact id without .html extension.',
        },
        width: {
          type: 'number',
          description: 'Viewport width in CSS pixels (default 1280).',
        },
        height: {
          type: 'number',
          description: 'Viewport height in CSS pixels (default 800).',
        },
        fullPage: {
          type: 'boolean',
          description: 'Capture full scrollable page height instead of viewport (default false).',
        },
        selector: {
          type: 'string',
          description: 'Optional CSS selector to capture a specific element instead of the page.',
        },
        delayMs: {
          type: 'number',
          minimum: 0,
          maximum: MAX_SCREENSHOT_DELAY_MS,
          description: `Optional delay in milliseconds (0-${MAX_SCREENSHOT_DELAY_MS}, default 0) to wait after fonts and layout settle before capturing.`,
        },
      },
      required: ['artifactId'],
      additionalProperties: false,
    },
    handler: async (args, bridge) => {
      const artifactId = requireString(args, 'artifactId')
      const width = optionalNumber(args, 'width')
      const height = optionalNumber(args, 'height')
      const fullPage = optionalBoolean(args, 'fullPage')
      const selector = optionalString(args, 'selector')
      const delayMs = optionalNumber(args, 'delayMs')
      if (delayMs !== undefined && (delayMs < 0 || delayMs > MAX_SCREENSHOT_DELAY_MS)) {
        throw new Error(`Parameter "delayMs" must be between 0 and ${MAX_SCREENSHOT_DELAY_MS}.`)
      }

      const result = await bridge.captureScreenshot(artifactId, {
        ...(width !== undefined ? { width } : {}),
        ...(height !== undefined ? { height } : {}),
        ...(fullPage !== undefined ? { fullPage } : {}),
        ...(selector !== undefined ? { selector } : {}),
        ...(delayMs !== undefined ? { delayMs } : {}),
      })

      return {
        content: [
          {
            type: 'image',
            data: result.base64,
            mimeType: result.mimeType,
          },
          {
            type: 'text',
            text: JSON.stringify(
              {
                artifactId: result.artifactId,
                mimeType: result.mimeType,
                width: result.width,
                height: result.height,
                byteLength: result.byteLength,
                ...(delayMs !== undefined || result.delayMs > 0 ? { delayMs: result.delayMs } : {}),
              },
              null,
              2,
            ),
          },
        ],
      }
    },
  },

  ...PLUGIN_TOOL_REGISTRY,

  get_ui_theme: {
    name: 'get_ui_theme',
    description:
      'Read the workspace .canvas/ui-theme.css core studio UI override stylesheet without creating it passively.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
    handler: async (_args, bridge) => {
      const result = await bridge.getUiTheme()
      return jsonTextResult(result)
    },
  },

  update_ui_theme: {
    name: 'update_ui_theme',
    description:
      'Write or reset .canvas/ui-theme.css to customize the Rosco Studio shell via [data-slot="..."] hooks and --ui-* CSS variables (live-reloaded over WebSocket).',
    inputSchema: {
      type: 'object',
      properties: {
        css: {
          type: 'string',
          description: 'CSS rules targeting Rosco Studio [data-slot="..."] selectors and --ui-* custom properties.',
        },
        reset: {
          type: 'boolean',
          description: 'Set true to remove .canvas/ui-theme.css and restore default studio styling.',
        },
      },
      additionalProperties: false,
    },
    handler: async (args, bridge) => {
      const css = optionalString(args, 'css')
      const reset = optionalBoolean(args, 'reset')
      if (reset !== true && css === undefined) {
        throw new Error('Provide either "css" or "reset: true".')
      }
      const result = await bridge.updateUiTheme({
        ...(css !== undefined ? { css } : {}),
        ...(reset !== undefined ? { reset } : {}),
      })
      return jsonTextResult(result)
    },
  },
}

export function listMcpTools(): Tool[] {
  return LOCAL_MCP_TOOLS.map((name) => {
    const def = TOOL_REGISTRY[name]
    return {
      name: def.name,
      description: def.description,
      inputSchema: def.inputSchema,
    }
  })
}

export async function callMcpTool(name: string, rawArgs: unknown, bridge: LocalMcpBridge): Promise<CallToolResult> {
  if (!(LOCAL_MCP_TOOLS as readonly string[]).includes(name)) {
    return errorResult(`Unknown tool "${name}".`)
  }
  const def = TOOL_REGISTRY[name as LocalMcpToolName]

  let args: Record<string, unknown>
  if (rawArgs === undefined) {
    args = {}
  } else if (isPlainObject(rawArgs)) {
    args = rawArgs
  } else {
    return errorResult('Tool arguments must be a JSON object.')
  }

  const allowedKeys = new Set(Object.keys(def.inputSchema.properties))
  for (const key of Object.keys(args)) {
    if (!allowedKeys.has(key)) {
      return errorResult(`Unexpected argument "${key}" for tool "${name}".`)
    }
  }

  for (const requiredKey of def.inputSchema.required ?? []) {
    if (args[requiredKey] === undefined) {
      return errorResult(`Missing required argument "${requiredKey}" for tool "${name}".`)
    }
  }

  try {
    return await def.handler(args, bridge)
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return errorResult(message)
  }
}
