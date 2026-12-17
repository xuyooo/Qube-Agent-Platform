import { setTimeout as delay } from 'node:timers/promises'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { Pool } from 'pg'
import * as C from '../../plugins/teamwork/contracts/index.js'
import { CommandError, type Principal, fail } from '../../plugins/teamwork/server/authz.js'
import { registerTeamwork, type TeamworkDependencies } from '../../plugins/teamwork/server/index.js'
import { ManagedExecutionSchema, PrepareExecutionInputSchema } from '../../internal/types/managed-execution.js'
import { mcpScopeRegistry } from './mcp/scope-registry'
import type { JwtPayload } from './services/auth'
import { createExecutionService, ExecutionError, type ExecutionDependencies } from './services/execution'
import { createManagedRuntimeTransport, managedExecutionSlots } from './services/execution/runtime-http'
import { admitWorkspace } from './services/teamwork-workspaces'
import { pluginGuardRegistry } from './services/plugin-guard-registry'
import { createTeamworkAfs, type ManagedAfsTransport } from './services/teamwork-afs'

type RuntimePlacement = Parameters<typeof createManagedRuntimeTransport>[0]
type Domain = TeamworkDependencies<McpServer>

type AfsAssembly =
  | { afs: Domain['afs']; managedAfs?: never }
  | { managedAfs: ManagedAfsTransport; afs?: never }

export type TeamworkAssemblyOptions = AfsAssembly & {
  pool: Pick<Pool, 'query' | 'connect'>
  boss: Domain['boss']
  runtime: {
    /** Host-owned address/secret directory. A current placement is for preparation only. */
    select(workspaceId: string): Promise<RuntimePlacement | null>
    lookup(workspaceId: string, instanceId: string): RuntimePlacement | null | Promise<RuntimePlacement | null>
    list(): Promise<RuntimePlacement[]>
  }
  verifyResolution: ExecutionDependencies['verifyResolution']
  onBackgroundError(error: unknown): void
  environmentIds: string[]
  templateUrl?: URL
}

const clock = { now: () => new Date() }
const protocolHeader = 'x-teamwork-protocol'
const noInternalCallbacks: Domain['internal'] = {
  // Local CP consumes claimed pg-boss jobs directly. No network callbacks are mounted.
  authenticate: async () => null,
  loadClaimedJob: async () => null,
}

function runtimeUnavailable(): never {
  throw new ExecutionError({ status: 503, code: 'runtime_unavailable', message: 'Managed Runtime unavailable' })
}

function streamEvents(
  pool: TeamworkAssemblyOptions['pool'], request: Request, principal: Principal, shutdown: AbortSignal,
): Response {
  let cursor = request.headers.get('last-event-id') ?? new URL(request.url).searchParams.get('after') ?? '0'
  if (!/^\d{1,19}$/.test(cursor) || BigInt(cursor) > 9223372036854775807n) {
    fail('invalid_input', 'Invalid event cursor')
  }
  const local = new AbortController()
  const signal = AbortSignal.any([local.signal, request.signal, shutdown])
  const encoder = new TextEncoder()
  const body = new ReadableStream<Uint8Array>({
    start(c) { c.enqueue(encoder.encode(': connected\n\n')) },
    async pull(c) {
      try {
        if (signal.aborted) { c.close(); return }
        const { rows } = await pool.query<{ id: string; task_id: string; version: number }>(
          `SELECT e.id::text AS id, e.task_id, t.version
             FROM teamwork_v3_events e JOIN teamwork_v3_tasks t ON t.id = e.task_id
             JOIN users u ON u.id = t.owner_id AND u.role IN ('user','admin')
            WHERE t.owner_id = $1 AND e.id > $2::bigint ORDER BY e.id LIMIT 100`,
          [principal.ownerId, cursor],
        )
        if (signal.aborted) { c.close(); return }
        if (rows.length === 0) {
          await delay(2_000, undefined, { signal })
          c.enqueue(encoder.encode(': keepalive\n\n'))
          return
        }
        for (const row of rows) {
          const event = C.InvalidationEventSchema.parse({ ...row, serverTime: clock.now().toISOString() })
          c.enqueue(encoder.encode(`id: ${event.id}\nevent: invalidation\ndata: ${JSON.stringify(event)}\n\n`))
          cursor = event.id
        }
      } catch (error) {
        if (local.signal.aborted) return
        if (signal.aborted) c.close()
        else c.error(error)
      }
    },
    cancel() { local.abort() },
  })
  return new Response(body, { headers: {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-store',
    'X-Accel-Buffering': 'no',
  } })
}

/** I1b assembly. The Host mounts this handler behind its existing user auth in X. */
export async function createTeamworkAssembly(options: TeamworkAssemblyOptions) {
  const { pool, runtime } = options
  const afs = options.managedAfs
    ? createTeamworkAfs({ pool, transport: options.managedAfs, selectRuntime: workspace => runtime.select(workspace) })
    : options.afs
  const shutdown = new AbortController()
  const requests = new WeakMap<Request, Principal>()
  const active = new Set<Promise<Response>>()
  async function pinned(workspaceId: string, instanceId: string | null) {
    if (!instanceId) return runtimeUnavailable()
    const placement = await runtime.lookup(workspaceId, instanceId)
    if (!placement || placement.workspaceId !== workspaceId || placement.instanceId !== instanceId) {
      return runtimeUnavailable()
    }
    return createManagedRuntimeTransport(placement)
  }
  const execution = createExecutionService({
    pool,
    slots: managedExecutionSlots,
    authority: {
      async authorize(tx, _operation, owner, caller) {
        if (caller && (caller.actor_id !== owner.owner_id || caller.service_id !== 'teamwork')) return false
        const { rowCount } = await tx.query(
          `SELECT 1 FROM teamwork_v3_tasks t JOIN users u ON u.id = t.owner_id
            WHERE t.id = $1 AND t.owner_id = $2 AND u.role IN ('user','admin')`,
          [owner.owner_ref, owner.owner_id],
        )
        return rowCount === 1
      },
      async authorizeResolution(tx, input) {
        const { rowCount } = await tx.query(
          "SELECT 1 FROM users WHERE id = $1 AND (role = 'admin' OR (id = $2 AND role = 'user'))",
          [input.resolution.actor_id, input.owner.owner_id],
        )
        return rowCount === 1
      },
    },
    runtimeFor(workspace, instance) {
      return {
        capabilities: async () => (await pinned(workspace, instance)).port.capabilities(),
        dispatch: async input => (await pinned(workspace, instance)).port.dispatch(input),
        lookup: async input => (await pinned(workspace, instance)).port.lookup(input),
        fence: async input => (await pinned(workspace, instance)).port.fence(input),
        interrupt: async input => (await pinned(workspace, instance)).port.interrupt(input),
      }
    },
    responses: {
      isPending: async (fact, requestId) => (await pinned(fact.workspace_id, fact.runtime_instance_id)).responses.isPending(fact, requestId),
      respond: async (fact, input) => (await pinned(fact.workspace_id, fact.runtime_instance_id)).responses.respond(fact, input),
    },
    verifyResolution: options.verifyResolution,
    onBackgroundError: options.onBackgroundError,
  })

  let workerHealthy = false
  const registration = await registerTeamwork<McpServer>({
    pool, boss: options.boss, clock, execution: execution.port, afs,
    mcpScopes: mcpScopeRegistry, pluginGuards: pluginGuardRegistry,
    internal: noInternalCallbacks, templateUrl: options.templateUrl,
    authenticate: async request => requests.get(request) ?? fail('not_found', 'Task not found'),
    async authorizeWorkspace(principal, workspaceId, tx) {
      if (tx && !(await admitWorkspace(tx, workspaceId))) return false
      const { rowCount } = await (tx ?? pool).query(
        `SELECT 1 FROM workspaces w JOIN workspace_placements p ON p.workspace_id=w.id
          WHERE w.id=$1 AND w.user_id=$2 AND w.status='running'
            AND p.desired_phase='running' AND p.spec->>'runtimeMode'='static'
            AND p.environment_id=ANY($3::text[])`,
        [workspaceId, principal.ownerId, options.environmentIds],
      )
      return rowCount === 1
    },
    async isAdministrator(actor) {
      const { rowCount } = await pool.query("SELECT 1 FROM users WHERE id = $1 AND role = 'admin'", [actor.id])
      return actor.kind === 'admin' && rowCount === 1
    },
    readProtocolMajor: request => request.headers.get(protocolHeader) === '1' ? 1 : null,
    async listAssignees(tx, task) {
      const { rows } = await tx.query<{ id: string; name: string }>(
        `SELECT w.id,w.name FROM workspaces w
           JOIN workspace_placements p ON p.workspace_id=w.id
           JOIN workspace_placements coordinator ON coordinator.workspace_id=$2
          WHERE w.user_id=$1 AND p.environment_id=coordinator.environment_id
            AND p.spec->>'runtimeMode'='static' AND p.desired_phase='running' AND w.status='running'
          ORDER BY w.name,w.id`,
        [task.owner_id, task.coordinator_id],
      )
      return rows
    },
    async authorizeAssignees(tx, task, workspaceIds) {
      for (const id of new Set(workspaceIds)) if (!(await admitWorkspace(tx, id))) return false
      const { rows } = await tx.query<{ id: string }>(
        `SELECT w.id FROM workspaces w
           JOIN workspace_placements p ON p.workspace_id=w.id
           JOIN workspace_placements coordinator ON coordinator.workspace_id=$2
          WHERE w.id=ANY($3::text[]) AND w.user_id=$1 AND p.environment_id=coordinator.environment_id
            AND p.spec->>'runtimeMode'='static' AND p.desired_phase='running' AND w.status='running'`,
        [task.owner_id, task.coordinator_id, workspaceIds],
      )
      return rows.length === new Set(workspaceIds).size
    },
    async resolveTarget(task, run) {
      let id = task.coordinator_id
      if (run.work_item_id) {
        const { rows } = await pool.query<{ assignee_id: string }>(
          `SELECT i.assignee_id FROM teamwork_v3_work_items i
             JOIN workspace_placements p ON p.workspace_id=i.assignee_id
             JOIN workspace_placements c ON c.workspace_id=$3 AND c.environment_id=p.environment_id
            WHERE i.id=$1 AND i.task_id=$2 AND p.spec->>'runtimeMode'='static'`,
          [run.work_item_id, task.id, task.coordinator_id],
        )
        if (!rows[0]) return runtimeUnavailable()
        id = rows[0].assignee_id
      }
      const { rowCount } = await pool.query(
        "SELECT 1 FROM workspaces WHERE id = $1 AND user_id = $2 AND status = 'running'",
        [id, task.owner_id],
      )
      if (rowCount !== 1) return runtimeUnavailable()
      const placement = await runtime.select(id)
      if (!placement || placement.workspaceId !== id) return runtimeUnavailable()
      if (!(await createManagedRuntimeTransport(placement).port.capabilities()).targeted_interrupt) return runtimeUnavailable()
      return { expected_runtime_instance_id: placement.instanceId }
    },
    async runtimeStatus(): ReturnType<Domain['runtimeStatus']> {
      const results = await Promise.allSettled((await runtime.list()).map(async placement => {
        const capabilities = await createManagedRuntimeTransport(placement).port.capabilities()
        const supportsExecution = capabilities.dispatch_deduplication && capabilities.execution_lookup
        return {
          runtime: capabilities.runtime,
          managed_execution: supportsExecution,
          targeted_interrupt: capabilities.targeted_interrupt,
          fence: capabilities.atomic_fence,
          mount_probe: (await createManagedRuntimeTransport(placement)
            .probeTeamworkMount('tw-' + '0'.repeat(32), 2_000).catch(() => null))?.outcome === 'observed',
        }
      }))
      const runtimes = new Map<C.Capabilities['runtimes'][number]['runtime'], C.Capabilities['runtimes'][number]>()
      for (const result of results) {
        if (result.status === 'fulfilled') runtimes.set(result.value.runtime, result.value)
      }
      return { workerReady: workerHealthy && registration.workers.ready, runtimes: [...runtimes.values()] }
    },
    events: (request, principal) => Promise.resolve(streamEvents(pool, request, principal, shutdown.signal)),
  })

  try {
    await execution.restoreSlots()
    await registration.workers.start()
    workerHealthy = true
  } catch (error) {
    await registration.stop()
    execution.close()
    throw error
  }

  const recovery = (async () => {
    while (!shutdown.signal.aborted) {
      try {
        let cursor: string | null = null
        do {
          cursor = await execution.recover(cursor)
        } while (cursor !== null && !shutdown.signal.aborted)
      } catch (error) {
        options.onBackgroundError(error)
      }
      await delay(5_000, undefined, { signal: shutdown.signal }).catch(() => {})
    }
  })()
  async function handle(request: Request, user: JwtPayload): Promise<Response> {
    if (shutdown.signal.aborted) return Response.json({ error: 'Service unavailable' }, { status: 503 })
    const { rows } = await pool.query<{ role: string }>('SELECT role FROM users WHERE id = $1', [user.sub])
    const role = rows[0]?.role
    if (role !== 'user' && role !== 'admin' || shutdown.signal.aborted) {
      return Response.json({ error: 'Task not found' }, { status: 404 })
    }
    const principal: Principal = { ownerId: user.sub, actor: { id: user.sub, kind: role === 'admin' ? 'admin' : 'owner' } }
    const url = new URL(request.url)
    if (request.method === 'GET' && url.pathname === '/api/teamwork/coordinators') {
      if (request.headers.get(protocolHeader) !== '1') {
        return Response.json({ code: 'protocol_mismatch' }, { status: 426 })
      }
      const { rows } = await pool.query(
        `SELECT w.id, w.name FROM workspaces w JOIN workspace_placements p ON p.workspace_id=w.id
          WHERE w.user_id=$1 AND w.status='running' AND p.desired_phase='running'
            AND p.spec->>'runtimeMode'='static' AND p.environment_id=ANY($2::text[])
          ORDER BY w.name,w.id`, [user.sub, options.environmentIds])
      return Response.json(rows, { headers: { 'Cache-Control': 'no-store' } })
    }
    const view = /^\/api\/teamwork\/([^/]+)\/sessions\/([^/]+)\/view$/.exec(url.pathname)
    if (request.method === 'GET' && view) {
      if (request.headers.get(protocolHeader) !== '1') {
        return Response.json({ code: 'protocol_mismatch' }, { status: 426 })
      }
      let task: string
      let session: string
      try { task = decodeURIComponent(view[1]); session = decodeURIComponent(view[2]) }
      catch { return Response.json({ code: 'invalid_input' }, { status: 400 }) }
      const { rows: facts } = await pool.query<{ input: unknown; fact: unknown; current: boolean; run_id: string | null; workspace_id: string }>(
        `SELECT e.input, e.fact, e.id = r.execution_id AS current, r.id AS run_id, s.workspace_id
         FROM teamwork_v3_sessions s JOIN teamwork_v3_tasks t ON t.id = s.task_id
         JOIN managed_executions e ON e.session_id = s.session_id AND e.workspace_id = s.workspace_id
           AND e.owner_ref = t.id AND e.owner_id = t.owner_id
         LEFT JOIN teamwork_v3_runs r ON r.id = s.current_run_id AND r.session_id = s.session_id
         WHERE t.id = $1 AND t.owner_id = $2 AND s.session_id = $3
         ORDER BY e.fact->>'started_at', e.id`, [task, principal.ownerId, session],
      )
      if (!facts.length) return Response.json({ code: 'not_found' }, { status: 404 })
      const messages = []
      let question = null
      for (const row of facts) {
        const fact = ManagedExecutionSchema.parse(row.fact)
        const input = PrepareExecutionInputSchema.parse(row.input)
        if (fact.started_at) messages.push({
          id: `${fact.id}:prompt`, role: 'user', content: input.prompt, blocks: [], created_at: fact.started_at,
        })
        if (fact.result !== null) messages.push({
          id: `${fact.id}:result`, role: 'assistant', content: fact.result, blocks: [], created_at: fact.ended_at ?? fact.last_event_at,
        })
        if (row.current && fact.status === 'waiting_input') {
          question = await (await pinned(fact.workspace_id, fact.runtime_instance_id)).readPendingQuestion(fact)
        }
      }
      return Response.json({ messages, question, run_id: facts[0].run_id, session_id: session, workspace_id: facts[0].workspace_id }, { headers: { 'Cache-Control': 'no-store' } })
    }
    requests.set(request, principal)
    try { return await registration.routes(request) }
    finally { requests.delete(request) }
  }

  let closing: Promise<void> | undefined
  return {
    fetch(request: Request, user: JwtPayload) {
      const pending = handle(request, user).catch(error => {
        if (error instanceof CommandError) return Response.json(error.body, { status: error.body.status })
        options.onBackgroundError(error)
        return Response.json({ code: 'unavailable' }, { status: 503 })
      })
      active.add(pending)
      void pending.finally(() => active.delete(pending))
      return pending
    },
    stop() {
      if (closing) return closing
      shutdown.abort()
      workerHealthy = false
      closing = (async () => {
        await Promise.allSettled([...active, recovery])
        await registration.stop()
        execution.close()
      })()
      return closing
    },
  }
}
