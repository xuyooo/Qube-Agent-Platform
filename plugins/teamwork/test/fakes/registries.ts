import type {
  McpScopeRegistration,
  McpScopeRegistry,
  McpSessionContext,
  PluginGuard,
  PluginGuardRegistry,
} from '../../server/ports.js'

export class FakePluginGuardRegistry implements PluginGuardRegistry {
  private guards = new Map<string, PluginGuard>()
  register(id: string, guard: PluginGuard): void {
    if (this.guards.has(id)) throw new Error(`Duplicate plugin guard: ${id}`)
    this.guards.set(id, guard)
  }
  get(id: string): PluginGuard | null {
    return this.guards.get(id) ?? null
  }
  unregister(id: string): void {
    this.guards.delete(id)
  }
}

export class FakeMcpScopeRegistry<TServer> implements McpScopeRegistry<TServer> {
  private scopes = new Map<string, McpScopeRegistration<TServer>>()
  register(scope: McpScopeRegistration<TServer>): void {
    if (this.scopes.has(scope.name)) throw new Error(`Duplicate MCP scope: ${scope.name}`)
    this.scopes.set(scope.name, scope)
  }
  get(name: string): McpScopeRegistration<TServer> | null {
    return this.scopes.get(name) ?? null
  }
  unregister(name: string): void {
    this.scopes.delete(name)
  }
  async resolve(context: McpSessionContext): Promise<McpScopeRegistration<TServer> | null> {
    let match: McpScopeRegistration<TServer> | null = null
    for (const scope of this.scopes.values()) {
      if (!(await scope.matches(context))) continue
      if (match) throw new Error('Multiple matching MCP scopes')
      match = scope
    }
    return match
  }
}
