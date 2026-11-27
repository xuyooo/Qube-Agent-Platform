import type { Context, Hono } from 'hono'
import * as E from '../types/managed-execution.js'
import * as M from '../types/mount-probe.js'
import { RuntimeError, type ManagedAcp } from './managed-execution.js'
import { observeMount } from './managed-mount-probe.js'

function error(c: Context, status: 400 | 401 | 404 | 412 | 503, code: string) {
  return c.json({ status, code, message: code }, status)
}
function authorize(runtime: ManagedAcp, c: Context, probe = false) {
  c.header('Cache-Control', 'no-store')
  if (!runtime.identity.configured) return error(c, 503, probe ? 'probe_unavailable' : 'capability_unavailable')
  if (!runtime.identity.authenticate(c.req.raw.headers)) {
    return error(c, probe ? 401 : 404, probe ? 'unauthenticated' : 'not_found')
  }
}
function query(c: Context, allowed: string[]): Record<string, string> | null {
  if (c.req.raw.body !== null) return null
  const values: Record<string, string> = Object.create(null)
  for (const [key, value] of new URL(c.req.url).searchParams) {
    if (!allowed.includes(key) || Object.hasOwn(values, key)) return null
    values[key] = value
  }
  return values
}
function runtimeError(c: Context, cause: unknown) {
  return cause instanceof RuntimeError
    ? c.json(cause.detail, cause.detail.status)
    : error(c, 503, 'runtime_unavailable')
}

const managedFields = new Set([
  'dispatch_key', 'expected_runtime_instance_id', 'workspace_id', 'prompt', 'caller', 'owner', 'execution_id',
])
export function isManagedAcpChat(c: Context, body?: unknown): boolean {
  if (c.req.raw.headers.has('authorization') || c.req.raw.headers.has('x-session-token')) return true
  return !!body && typeof body === 'object' && Object.keys(body).some(key => managedFields.has(key))
}

export async function handleManagedAcpChat(runtime: ManagedAcp, c: Context, body?: unknown) {
  const denied = authorize(runtime, c)
  if (denied) return denied
  try {
    if (body === undefined) body = await c.req.json()
  } catch {
    return error(c, 400, 'invalid_request')
  }
  const parsed = E.RuntimeDispatchInputSchema.safeParse(body)
  const token = c.req.header('x-session-token') ?? ''
  if (!parsed.success || new URL(c.req.url).search ||
      (token && (!/^[\x21-\x7e]+$/.test(token) || token.includes(',')))) {
    return error(c, 400, 'invalid_request')
  }
  try {
    return c.json(await runtime.dispatch(parsed.data, token))
  } catch (cause) {
    return runtimeError(c, cause)
  }
}

export function registerManagedAcpRoutes(app: Hono, runtime: ManagedAcp) {
  const routes = E.MANAGED_RUNTIME_ROUTES
  app.get(routes.capabilities.path, async (c) => {
    const denied = authorize(runtime, c)
    if (denied) return denied
    if (!query(c, [])) return error(c, 400, 'invalid_request')
    try { return c.json(await runtime.port.capabilities()) }
    catch (cause) { return runtimeError(c, cause) }
  })
  app.get(routes.lookup.path, async (c) => {
    const denied = authorize(runtime, c)
    if (denied) return denied
    const q = query(c, ['expected_runtime_instance_id'])
    const input = E.RuntimeTargetSchema.safeParse(q && { ...q, dispatch_key: c.req.param('key') })
    if (!input.success) return error(c, 400, 'invalid_request')
    try {
      const result = await runtime.port.lookup(input.data)
      return c.json(result, result.outcome === 'found' ? 200 : 404)
    } catch (cause) { return runtimeError(c, cause) }
  })
  app.post(routes.fence.path, async (c) => {
    const denied = authorize(runtime, c)
    if (denied) return denied
    let body: unknown
    try { body = await c.req.json() } catch { return error(c, 400, 'invalid_request') }
    const input = E.RuntimeTargetSchema.safeParse(body)
    if (!input.success || input.data.dispatch_key !== c.req.param('key') || new URL(c.req.url).search) {
      return error(c, 400, 'invalid_request')
    }
    try { return c.json(await runtime.port.fence(input.data)) }
    catch (cause) { return runtimeError(c, cause) }
  })
  app.post(routes.interrupt.path, async (c) => {
    const denied = authorize(runtime, c)
    if (denied) return denied
    let body: unknown
    try { body = await c.req.json() } catch { return error(c, 400, 'invalid_request') }
    const input = E.RuntimeInterruptInputSchema.safeParse(body)
    if (!input.success || input.data.dispatch_key !== c.req.param('key') || new URL(c.req.url).search) {
      return error(c, 400, 'invalid_request')
    }
    try { return c.json(await runtime.port.interrupt(input.data)) }
    catch (cause) { return runtimeError(c, cause) }
  })
  for (const [route, root] of [
    [M.MOUNT_PROBE_ROUTE, M.MOUNT_PROBE_ROOT],
    [M.TEAMWORK_MOUNT_PROBE_ROUTE, M.TEAMWORK_MOUNT_ROOT],
  ] as const) {
    app.get(route, async (c) => {
      const denied = authorize(runtime, c, true)
      if (denied) return denied
      const q = query(c, ['workspace_id', 'expected_runtime_instance_id'])
      const input = M.MountProbeRequestSchema.safeParse(q && { ...q, mount_name: c.req.param('mount_name') })
      if (!input.success ||
        new URL(c.req.url).pathname !== route.replace(':mount_name', input.data.mount_name) ||
        (root === M.TEAMWORK_MOUNT_ROOT && !M.TeamworkMountNameSchema.safeParse(input.data.mount_name).success)) {
        return error(c, 400, 'invalid_request')
      }
      if (input.data.workspace_id !== runtime.identity.workspaceId) return error(c, 404, 'not_found')
      if (input.data.expected_runtime_instance_id !== runtime.identity.instanceId) {
        return error(c, 412, 'runtime_instance_mismatch')
      }
      try {
        return c.json(await observeMount(input.data, runtime.identity.instanceId, root))
      } catch {
        return error(c, 503, 'probe_unavailable')
      }
    })
  }
}
