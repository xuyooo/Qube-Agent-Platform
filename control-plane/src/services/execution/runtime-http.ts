import * as E from '../../../../internal/types/managed-execution.js'
import * as Q from '../../../../internal/types/native-execution.js'
import * as M from '../../../../internal/types/mount-probe.js'
import { ensureTokenForExecution } from '../../lib/session-token'
import { acquireTurn, restoreTurn } from '../chat/turn-gate'
import { ExecutionError, type ExecutionSlots, type NativeExecutionResponses } from './types'

interface ManagedRuntimeConnection {
  /** Trusted placement address. Do not derive this from HTTP caller inputs. */
  url: string
  workspaceId: string
  instanceId: string
  runtime: E.ManagedRuntimeCapabilities['runtime']
  bearer: string
}

export const managedExecutionSlots: ExecutionSlots = {
  acquire: execution => acquireTurn(execution.workspace_id),
  restore: execution => restoreTurn(execution.workspace_id),
}

function unavailable(): never {
  throw new ExecutionError({ status: 503, code: 'runtime_unavailable', message: 'Managed Runtime unavailable' })
}

function mismatch(): never {
  throw new ExecutionError({ status: 412, code: 'runtime_instance_mismatch', message: 'Runtime instance does not match' })
}

/** Frozen transport with no retries or fallback to the latest placement. */
export function createManagedRuntimeTransport(connection: ManagedRuntimeConnection) {
  const base = new URL(connection.url)
  if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password || !connection.bearer) {
    unavailable()
  }

  async function request(
    method: 'GET' | 'POST', path: string, body?: unknown, sessionToken?: string, timeoutMs = 10_000,
  ) {
    const headers = new Headers({ Authorization: `Bearer ${connection.bearer}` })
    if (body !== undefined) headers.set('Content-Type', 'application/json')
    if (sessionToken) headers.set('X-Session-Token', sessionToken)
    try {
      const response = await fetch(new URL(path, base), {
        method, headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: 'error',
        signal: AbortSignal.timeout(Math.min(timeoutMs, 10_000)),
      })
      return { status: response.status, payload: await response.json() as unknown }
    } catch {
      return unavailable()
    }
  }

  function accepted(reply: { status: number; payload: unknown }): unknown {
    if (reply.status === 200) return reply.payload
    const parsed = E.ManagedExecutionErrorSchema.safeParse(reply.payload)
    if (parsed.success && parsed.data.status === reply.status) throw new ExecutionError(parsed.data)
    return unavailable()
  }

  const routes = E.MANAGED_RUNTIME_ROUTES
  const pinned = (target: E.RuntimeTarget) => {
    if (target.expected_runtime_instance_id !== connection.instanceId) mismatch()
  }
  const keyedPath = (path: string, dispatchKey: string) => path.replace(':key', encodeURIComponent(dispatchKey))
  const urlWith = (path: string, query: Record<string, string>) => `${path}?${new URLSearchParams(query)}`

  const port: E.ManagedRuntimePort = {
    async capabilities() {
      const reply = await request('GET', routes.capabilities.path)
      const parsed = E.ManagedRuntimeCapabilitiesSchema.parse(accepted(reply))
      if (parsed.runtime_instance_id !== connection.instanceId || parsed.runtime !== connection.runtime) mismatch()
      return parsed
    },
    async dispatch(input) {
      pinned(input)
      if (input.workspace_id !== connection.workspaceId || !input.session_id) unavailable()
      const sessionToken = await ensureTokenForExecution(connection.workspaceId, input.session_id, input.execution_id)
      if (!sessionToken) unavailable()
      const reply = await request('POST', routes.dispatch.path, input, sessionToken)
      return E.RuntimeExecutionFactSchema.parse(accepted(reply))
    },
    async lookup(input) {
      pinned(input)
      const path = keyedPath(routes.lookup.path, input.dispatch_key)
      const reply = await request('GET', urlWith(path, { expected_runtime_instance_id: connection.instanceId }))
      if (reply.status === 404) {
        const parsed = E.RuntimeLookupOutcomeSchema.safeParse(reply.payload)
        if (parsed.success && parsed.data.outcome === 'not_found') return parsed.data
      }
      const parsed = E.RuntimeLookupOutcomeSchema.parse(accepted(reply))
      if (parsed.outcome !== 'found') unavailable()
      return parsed
    },
    async fence(input) {
      pinned(input)
      const reply = await request('POST', keyedPath(routes.fence.path, input.dispatch_key), input)
      return E.RuntimeFenceOutcomeSchema.parse(accepted(reply))
    },
    async interrupt(input) {
      pinned(input)
      const reply = await request('POST', keyedPath(routes.interrupt.path, input.dispatch_key), input)
      return E.RuntimeInterruptOutcomeSchema.parse(accepted(reply))
    },
  }

  function nativeTarget(execution: E.ManagedExecution): Omit<Q.RuntimeQuestionTarget, 'request_id'> {
    if (
      execution.workspace_id !== connection.workspaceId ||
      execution.runtime_instance_id !== connection.instanceId ||
      !execution.session_id
    ) mismatch()
    return {
      dispatch_key: execution.dispatch_key,
      expected_runtime_instance_id: connection.instanceId,
      execution_id: execution.id,
      workspace_id: execution.workspace_id,
      session_id: execution.session_id,
    }
  }

  async function readPendingQuestion(execution: E.ManagedExecution, requestId?: string) {
    if (connection.runtime !== 'claude-code') return null
    const { dispatch_key, ...query } = nativeTarget(execution)
    const path = keyedPath(Q.RUNTIME_QUESTION_ROUTE, dispatch_key)
    const reply = await request('GET', urlWith(path, requestId ? { ...query, request_id: requestId } : query))
    const pending = Q.RuntimeQuestionPendingSchema.parse(accepted(reply))
    return pending.pending ? pending.question : null
  }

  const responses: NativeExecutionResponses = {
    async isPending(execution, requestId) {
      return (await readPendingQuestion(execution, requestId)) !== null
    },
    async respond(execution, input) {
      if (connection.runtime !== 'claude-code') unavailable()
      const target = { ...nativeTarget(execution), request_id: input.request_id }
      if (target.execution_id !== input.execution_id || target.session_id !== input.session_id) unavailable()
      const body = Q.RuntimeQuestionReplySchema.parse({
        ...target, response_id: input.response_id, answers: JSON.parse(input.answer) as unknown,
      })
      const reply = await request('POST', keyedPath(Q.RUNTIME_QUESTION_ROUTE, target.dispatch_key), body)
      if (!Q.RuntimeQuestionAcceptedSchema.parse(accepted(reply)).accepted) {
        throw new ExecutionError({ status: 409, code: 'execution_conflict', message: 'Managed question no longer pending' })
      }
    },
  }
  async function probeTeamworkMount(name: string, timeoutMs: number) {
    const mount = M.TeamworkMountNameSchema.parse(name)
    const path = M.TEAMWORK_MOUNT_PROBE_ROUTE.replace(':mount_name', encodeURIComponent(mount))
    const reply = await request('GET', urlWith(path, {
      workspace_id: connection.workspaceId,
      expected_runtime_instance_id: connection.instanceId,
    }), undefined, undefined, timeoutMs)
    if (reply.status !== 200) return unavailable()
    const result = M.MountProbeOutcomeSchema.parse(reply.payload)
    if (
      result.workspace_id !== connection.workspaceId ||
      result.runtime_instance_id !== connection.instanceId || result.mount_name !== mount
    ) mismatch()
    return result
  }

  return { port, responses, readPendingQuestion, probeTeamworkMount }
}
