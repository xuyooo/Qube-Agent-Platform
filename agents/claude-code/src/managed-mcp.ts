import { serve } from '@hono/node-server'
import type { McpServerConfig } from '@anthropic-ai/claude-agent-sdk'
import { Hono } from 'hono'
import { CP_URL, WORKSPACE_ID, cpAuthHeaders, getUserMcpServers } from './config.js'
import { jinaServer } from './web-tools.js'

const requestHeaders = [
  'content-type',
  'accept',
  'mcp-session-id',
  'mcp-protocol-version',
  'last-event-id',
]

/** Per-turn loopback hop keeps the Core token out of SDK argv and environment. */
export async function openManagedMcp(sessionToken: string) {
  const auth = cpAuthHeaders()
  const cpUrl = CP_URL
  const workspaceId = WORKSPACE_ID
  if (!cpUrl || !workspaceId || !auth.Authorization) throw new Error('MCP unavailable')

  const app = new Hono()
  app.all('/platform', async (c) => {
    const headers = new Headers({
      ...auth,
      'X-Workspace-ID': workspaceId,
      'X-Agent-ID': workspaceId,
      'X-Session-Token': sessionToken,
    })
    for (const name of requestHeaders) {
      const value = c.req.header(name)
      if (value) headers.set(name, value)
    }

    try {
      const method = c.req.method
      const response = await fetch(`${cpUrl.replace(/\/+$/, '')}/mcp`, {
        method,
        headers,
        body: method === 'GET' || method === 'HEAD' ? undefined : await c.req.arrayBuffer(),
        redirect: 'error',
        signal: c.req.raw.signal,
      })
      const outgoing = new Headers(response.headers)
      for (const name of ['content-length', 'content-encoding', 'transfer-encoding', 'connection']) {
        outgoing.delete(name)
      }
      return new Response(response.body, { status: response.status, headers: outgoing })
    } catch {
      return c.json({ error: 'MCP unavailable' }, 502)
    }
  })

  const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 })
  await new Promise<void>((resolve, reject) => {
    if (server.listening) resolve()
    else {
      server.once('error', reject)
      server.once('listening', () => {
        server.off('error', reject)
        resolve()
      })
    }
  })
  const address = server.address()
  if (!address || typeof address === 'string') {
    server.close()
    throw new Error('MCP unavailable')
  }

  const servers: Record<string, McpServerConfig> = {
    exa: { type: 'http', url: 'https://mcp.exa.ai/mcp' },
    'web-fetch': jinaServer,
  }
  for (const [name, config] of Object.entries(getUserMcpServers())) {
    if (name === 'tos-platform') continue
    if (config.url) {
      servers[name] = { type: config.type === 'sse' ? 'sse' : 'http', url: config.url, headers: config.headers }
    } else if (config.command) {
      servers[name] = { type: 'stdio', command: config.command, args: config.args, env: config.env }
    }
  }
  servers['tos-platform'] = { type: 'http', url: `http://127.0.0.1:${address.port}/platform` }
  return {
    servers,
    close() {
      server.close()
      if ('closeAllConnections' in server) server.closeAllConnections()
    },
  }
}
