import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type {
  McpScopeRegistration,
  McpScopeRegistry,
} from '../../../internal/types/plugin-extensions.js'

export function createMcpScopeRegistry<TServer>(): McpScopeRegistry<TServer> {
  const scopes = new Map<string, McpScopeRegistration<TServer>>()
  return {
    register(scope) {
      if (scopes.has(scope.name)) throw new Error('MCP scope already registered')
      scopes.set(scope.name, scope)
    },
    get(name) {
      return scopes.get(name) ?? null
    },
    unregister(name) {
      scopes.delete(name)
    },
    async resolve(context) {
      let match: McpScopeRegistration<TServer> | null = null
      for (const scope of scopes.values()) {
        if (!(await scope.matches(context))) continue
        if (match) throw new Error('Multiple MCP scopes matched')
        match = scope
      }
      return match
    },
  }
}

/** This registry is shared by the HTTP server and the Host installation. */
export const mcpScopeRegistry = createMcpScopeRegistry<McpServer>()
