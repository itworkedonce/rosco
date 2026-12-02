import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import type { LocalMcpBridge } from '../bridge.ts'
import type { ToolDefinition } from '../tools.ts'

function jsonResult(payload: unknown, isError = false): CallToolResult {
  return {
    ...(isError ? { isError: true } : {}),
    content: [
      {
        type: 'text',
        text: JSON.stringify(payload, null, 2),
      },
    ],
  }
}

function reqString(args: Record<string, unknown>, key: string): string {
  const val = args[key]
  if (typeof val !== 'string' || !val.trim()) {
    throw new Error(`Parameter "${key}" must be a non-empty string.`)
  }
  return val.trim()
}

function reqCodeString(args: Record<string, unknown>, key: string): string {
  const val = args[key]
  if (typeof val !== 'string' || val.trim().length === 0) {
    throw new Error(`Parameter "${key}" must be a non-empty string.`)
  }
  return val
}

function optBoolean(args: Record<string, unknown>, key: string): boolean | undefined {
  const val = args[key]
  if (val === undefined) return undefined
  if (typeof val !== 'boolean') {
    throw new Error(`Parameter "${key}" must be a boolean.`)
  }
  return val
}

function reqBoolean(args: Record<string, unknown>, key: string): boolean {
  const val = args[key]
  if (typeof val !== 'boolean') {
    throw new Error(`Parameter "${key}" must be a boolean.`)
  }
  return val
}

export type PluginToolName = 'get_plugin_contract' | 'list_plugins' | 'read_plugin' | 'write_plugin' | 'toggle_plugin'

export const PLUGIN_TOOL_REGISTRY: Record<PluginToolName, ToolDefinition> = {
  get_plugin_contract: {
    name: 'get_plugin_contract',
    description: 'Read the workspace .canvas/plugin-contract.d.ts TypeScript contract for Semantic Canvas plugins.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
    handler: async (_args, bridge: LocalMcpBridge) => {
      const result = await bridge.getPluginContract()
      return jsonResult(result)
    },
  },

  list_plugins: {
    name: 'list_plugins',
    description: 'List all workspace and user plugins along with enabled state, category, and compile status.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
    handler: async (_args, bridge: LocalMcpBridge) => {
      const result = await bridge.listPlugins()
      return jsonResult(result)
    },
  },

  read_plugin: {
    name: 'read_plugin',
    description: 'Read a plugin TypeScript source file by id.',
    inputSchema: {
      type: 'object',
      properties: {
        id: {
          type: 'string',
          description: 'Plugin id (e.g. "token-inspector" or "custom-tool").',
        },
      },
      required: ['id'],
      additionalProperties: false,
    },
    handler: async (args, bridge: LocalMcpBridge) => {
      const id = reqString(args, 'id')
      const result = await bridge.readPlugin(id)
      return jsonResult(result)
    },
  },

  write_plugin: {
    name: 'write_plugin',
    description:
      'Compile TypeScript plugin code in RAM before touching disk; if compilation fails, returns compile diagnostics without overwriting disk. Optionally enable or disable it in .canvas/plugins.config.json.',
    inputSchema: {
      type: 'object',
      properties: {
        id: {
          type: 'string',
          description: 'Plugin id (filename stem in .canvas/plugins/<id>.ts).',
        },
        code: {
          type: 'string',
          description: 'Complete TypeScript ES module source exporting a SemanticCanvasPlugin default export.',
        },
        enable: {
          type: 'boolean',
          description: 'Optional boolean to enable or disable the plugin in .canvas/plugins.config.json.',
        },
      },
      required: ['id', 'code'],
      additionalProperties: false,
    },
    handler: async (args, bridge: LocalMcpBridge) => {
      const id = reqString(args, 'id')
      const code = reqCodeString(args, 'code')
      const enable = optBoolean(args, 'enable')
      const result = await bridge.writePlugin({ id, code, ...(enable !== undefined ? { enable } : {}) })
      return jsonResult(result, !result.ok)
    },
  },

  toggle_plugin: {
    name: 'toggle_plugin',
    description: 'Enable or disable a plugin in .canvas/plugins.config.json and broadcast plugins:updated.',
    inputSchema: {
      type: 'object',
      properties: {
        id: {
          type: 'string',
          description: 'Plugin id to toggle.',
        },
        enabled: {
          type: 'boolean',
          description: 'True to enable, false to disable.',
        },
      },
      required: ['id', 'enabled'],
      additionalProperties: false,
    },
    handler: async (args, bridge: LocalMcpBridge) => {
      const id = reqString(args, 'id')
      const enabled = reqBoolean(args, 'enabled')
      const result = await bridge.togglePlugin(id, enabled)
      return jsonResult(result)
    },
  },
}
