import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { LocalMcpBridge } from './bridge.ts'
import { callMcpTool, listMcpTools } from './tools.ts'

// Ensure stdout remains 100% pure MCP JSON-RPC 2.0 framing by routing all console logs to stderr.
const redirectToStderr = (...args: unknown[]): void => {
  console.error(...args)
}
console.log = redirectToStderr
console.info = redirectToStderr
console.debug = redirectToStderr
console.warn = redirectToStderr

async function main(): Promise<void> {
  const bridge = new LocalMcpBridge()
  const rules = bridge.getDesignRules()
  const instructions = rules.content.trim()
    ? `Design System Rules (${rules.path}):\n\n${rules.content.trim()}`
    : undefined
  const server = new Server(
    {
      name: 'semantic-canvas-local-mcp',
      version: '0.1.0',
    },
    {
      capabilities: {
        tools: {},
      },
      ...(instructions ? { instructions } : {}),
    },
  )

  server.setRequestHandler(ListToolsRequestSchema, () => ({
    tools: listMcpTools(),
  }))

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    return callMcpTool(request.params.name, request.params.arguments, bridge)
  })

  const transport = new StdioServerTransport()

  let shuttingDown = false
  const shutdown = async (): Promise<void> => {
    if (shuttingDown) return
    shuttingDown = true
    await bridge.close()
    await server.close().catch(() => {})
    process.exit(0)
  }

  transport.onclose = () => {
    void shutdown()
  }

  process.on('SIGINT', () => {
    void shutdown()
  })
  process.on('SIGTERM', () => {
    void shutdown()
  })

  await server.connect(transport)
}

main().catch((err: unknown) => {
  console.error('[local-mcp] fatal startup error:', err)
  process.exit(1)
})
