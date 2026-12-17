import type { Context, Hono } from 'hono'
import * as E from '../../../internal/types/managed-execution.js'
import * as M from '../../../internal/types/mount-probe.js'
import * as Q from '../../../internal/types/native-execution.js'
import { authenticateManaged, managedConfigured, managedWorkspaceId, runtimeInstanceId } from './managed-security.js'
import { createManagedRuntime, RuntimeError } from './managed-runtime.js'
import { observeMount } from './mount-probe.js'

export const managedRuntime = createManagedRuntime()
function error(c: Context, status: 400 | 401 | 404 | 409 | 412 | 503, code: string) {
  return c.json({ status, code, message: code }, status)
}
function authenticate(c: Context, probe = false) {
  c.header('Cache-Control', 'no-store')
  if (!managedConfigured) return error(c, 503, probe ? 'probe_unavailable' : 'capability_unavailable')
  if (!authenticateManaged(c.req.raw.headers)) {
    // Execution's frozen error union has no 401. Conceal all execution data.
    return error(c, probe ? 401 : 404, probe ? 'unauthenticated' : 'not_found')
  }
}
function params(c: Context): Record<string, string> | null {
  const values: Record<string, string> = Object.create(null)
  for (const [key, value] of new URL(c.req.url).searchParams) {
    if (Object.hasOwn(values, key)) return null
    values[key] = value
  }
  return values
}
type RuntimeReply =
  | E.ManagedRuntimeCapabilities
  | E.RuntimeExecutionFact
  | E.RuntimeFenceOutcome
  | E.RuntimeInterruptOutcome
  | Q.RuntimeQuestionPending
  | { accepted: boolean }

async function execute(c: Context, action: () => Promise<RuntimeReply>) {
  try { return c.json(await action()) }
  catch (cause) {
    if (cause instanceof RuntimeError) return c.json(cause.detail, cause.detail.status)
    return error(c, 503, 'runtime_unavailable')
  }
}
const managedKeys = new Set(['dispatch_key', 'expected_runtime_instance_id', 'workspace_id', 'prompt', 'caller', 'owner', 'execution_id'])
export function isManagedChat(c: Context, body?: unknown): boolean {
  if (c.req.raw.headers.has('authorization') || c.req.raw.headers.has('x-session-token')) return true
  return !!body && typeof body === 'object' && Object.keys(body).some(key => managedKeys.has(key))
}
export async function managedChat(c: Context, body?: unknown) {
  const denied = authenticate(c)
  if (denied) return denied
  try {
    if (body === undefined) body = await c.req.json()
  } catch {
    return error(c, 400, 'invalid_request')
  }
  const parsed = E.RuntimeDispatchInputSchema.safeParse(body)
  if (!parsed.success || new URL(c.req.url).search) return error(c, 400, 'invalid_request')
  if (parsed.data.workspace_id !== managedWorkspaceId) return error(c, 404, 'not_found')
  if (parsed.data.expected_runtime_instance_id !== runtimeInstanceId) return error(c, 412, 'runtime_instance_mismatch')
  // Trusted transport metadata, NOT part of the frozen JSON body. Core must mint
  // this for the exact registered Session. Never use Authorization as its value.
  const credential = c.req.header('x-session-token')
  if (credential && (!/^[\x21-\x7e]+$/.test(credential) || credential.includes(',') || credential.startsWith('Bearer '))) {
    return error(c, 400, 'invalid_request')
  }
  return execute(c, () => managedRuntime.dispatch(parsed.data, credential ?? ''))
}

export function registerManagedRoutes(app: Hono) {
  app.get('/executions/capabilities', async c => {
    const denied = authenticate(c); if (denied) return denied
    if (new URL(c.req.url).search || c.req.raw.body !== null) return error(c, 400, 'invalid_request')
    return execute(c, () => managedRuntime.port.capabilities())
  })
  app.get('/executions/:key', async c => {
    const denied = authenticate(c); if (denied) return denied
    const query = params(c)
    const parsed = E.RuntimeTargetSchema.safeParse(query && { ...query, dispatch_key: c.req.param('key') })
    if (!parsed.success || !query || Object.keys(query).some(k => k !== 'expected_runtime_instance_id') || c.req.raw.body !== null) return error(c, 400, 'invalid_request')
    try {
      const outcome = await managedRuntime.port.lookup(parsed.data)
      return c.json(outcome, outcome.outcome === 'found' ? 200 : 404)
    } catch (cause) {
      if (cause instanceof RuntimeError) return c.json(cause.detail, cause.detail.status)
      return error(c, 503, 'runtime_unavailable')
    }
  })
  for (const operation of ['fence', 'interrupt'] as const) {
    app.post(`/executions/:key/${operation}`, async c => {
      const denied = authenticate(c); if (denied) return denied
      let body: unknown
      try { body = await c.req.json() } catch { return error(c, 400, 'invalid_request') }
      if (new URL(c.req.url).search) return error(c, 400, 'invalid_request')
      if (operation === 'fence') {
        const parsed = E.RuntimeTargetSchema.safeParse(body)
        if (!parsed.success || parsed.data.dispatch_key !== c.req.param('key')) return error(c, 400, 'invalid_request')
        return execute(c, () => managedRuntime.port.fence(parsed.data))
      }
      const parsed = E.RuntimeInterruptInputSchema.safeParse(body)
      if (!parsed.success || parsed.data.dispatch_key !== c.req.param('key')) return error(c, 400, 'invalid_request')
      return execute(c, () => managedRuntime.port.interrupt(parsed.data))
    })
  }
  app.get(Q.RUNTIME_QUESTION_ROUTE, async c => {
    const denied = authenticate(c)
    if (denied) return denied
    const query = params(c)
    const input = Q.RuntimeQuestionLookupSchema.safeParse(query && {
      ...query, dispatch_key: c.req.param('key'),
    })
    if (!input.success || !query || Object.hasOwn(query, 'dispatch_key') || c.req.raw.body !== null) {
      return error(c, 400, 'invalid_request')
    }
    return execute(c, async () => {
      const pending = managedRuntime.nativeResponses.pending(input.data)
      return pending
        ? { pending: true, question: Q.NativeQuestionSchema.parse(pending) }
        : { pending: false }
    })
  })

  app.post(Q.RUNTIME_QUESTION_ROUTE, async c => {
    const denied = authenticate(c)
    if (denied) return denied
    let body: unknown
    try { body = await c.req.json() } catch { return error(c, 400, 'invalid_request') }
    const input = Q.RuntimeQuestionReplySchema.safeParse(body)
    if (!input.success || input.data.dispatch_key !== c.req.param('key') || new URL(c.req.url).search) {
      return error(c, 400, 'invalid_request')
    }
    const { response_id, answers, ...target } = input.data
    return execute(c, async () => ({ accepted: managedRuntime.nativeResponses.respond(target, response_id, answers) }))
  })

  for (const [route, root] of [
    [M.MOUNT_PROBE_ROUTE, M.MOUNT_PROBE_ROOT],
    [M.TEAMWORK_MOUNT_PROBE_ROUTE, M.TEAMWORK_MOUNT_ROOT],
  ] as const) {
    app.get(route, async c => {
      const denied = authenticate(c, true); if (denied) return denied
      const query = params(c)
      const parsed = M.MountProbeRequestSchema.safeParse(query && { ...query, mount_name: c.req.param('mount_name') })
      if (!parsed.success || !query || Object.keys(query).some(k => !['workspace_id', 'expected_runtime_instance_id'].includes(k)) ||
        new URL(c.req.url).pathname !== route.replace(':mount_name', parsed.data.mount_name) || c.req.raw.body !== null ||
        (root === M.TEAMWORK_MOUNT_ROOT && !M.TeamworkMountNameSchema.safeParse(parsed.data.mount_name).success)) {
        return error(c, 400, 'invalid_request')
      }
      if (parsed.data.workspace_id !== managedWorkspaceId) return error(c, 404, 'not_found')
      if (parsed.data.expected_runtime_instance_id !== runtimeInstanceId) return error(c, 412, 'runtime_instance_mismatch')
      try {
        return c.json(M.MountProbeOutcomeSchema.parse(await observeMount(parsed.data, root)))
      } catch {
        return error(c, 503, 'probe_unavailable')
      }
    })
  }
}
