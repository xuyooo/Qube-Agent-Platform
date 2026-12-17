import { ZodError, z } from 'zod'
import {
  ManagedExecutionSchema,
  PrepareExecutionInputSchema,
} from '../../../internal/types/managed-execution.js'
import * as C from '../contracts/index.js'
import { type PersistedReconcileJob, createReconcileWorker } from '../worker/reconcile.js'
import { CommandError, fail } from './authz.js'
import type { Clock, ExecutionPort, QueuePort, Reconciler, Repos, RunLifecycle } from './ports.js'
import { terminalRun } from './reconcile/decision.js'
import { wakeTask } from './reconcile/wake.js'

/** Host authenticates the service AND binds these identifiers to a trusted
 * subscription/queue/provider credential. Copying request JSON is not authentication.
 * An execution/resource notification is only a hint: no reported facts are accepted. */
export type InternalIdentity =
  | { kind: 'scheduler'; serviceId: string }
  | {
      kind: 'execution'
      serviceId: string
      ownerId: string
      taskId: string
      runId: string
      executionId: string
      sessionId: string
      runtimeInstanceId: string
      workspaceId: string
    }
  | {
      kind: 'resource'
      serviceId: string
      ownerId: string
      taskId: string
      resourceId: string
      opId: string
    }

export interface InternalRouteDependencies {
  repos: Repos
  queue: QueuePort
  clock: Clock
  execution: ExecutionPort
  authenticate(request: Request): Promise<InternalIdentity | null>
  /** Load/authorize a claimed durable job from Host queue storage. Must not construct
   * a job from the HTTP body. Host owns acknowledgement and retry of this job. */
  loadClaimedJob(
    jobId: string,
    identity: Extract<InternalIdentity, { kind: 'scheduler' }>,
  ): Promise<PersistedReconcileJob | null>
  forOwner(ownerId: string): { reconciler: Reconciler; runs: RunLifecycle }
}
const JobBody = z.strictObject({ job_id: C.IdSchema })
const HintBody = z.strictObject({})

export function createInternalRoutes(deps: InternalRouteDependencies) {
  const worker = createReconcileWorker({
    repos: deps.repos,
    forOwner: (id) => deps.forOwner(id).reconciler,
  })
  async function executionHint(identity: Extract<InternalIdentity, { kind: 'execution' }>) {
    const { repos } = deps
    async function bound(tx: C.Tx) {
      await repos.getSettings(tx, true)
      const task = await repos.getTask(tx, identity.taskId, identity.ownerId, true)
      const run = await repos.getRun(tx, identity.runId)
      if (
        !task ||
        !run ||
        run.task_id !== task.id ||
        run.kind !== 'coordinator' ||
        run.work_item_id !== null ||
        task.coordinator_id !== identity.workspaceId ||
        run.execution_id !== identity.executionId ||
        run.session_id !== identity.sessionId
      )
        fail('not_found', 'Execution binding not found')
      const binding = await repos.getSession(tx, identity.sessionId)
      const prepared = await repos.getCommand(tx, `teamwork:run:${run.id}`, 'prepare')
      if (
        !prepared ||
        binding?.task_id !== task.id ||
        binding.workspace_id !== identity.workspaceId ||
        binding.role !== 'coordinator' ||
        binding.work_item_id !== null ||
        (binding.current_run_id !== run.id && !terminalRun(run))
      )
        fail('not_found', 'Execution binding not found')
      const input = PrepareExecutionInputSchema.parse(prepared.response)
      if (
        input.expected_runtime_instance_id !== identity.runtimeInstanceId ||
        input.dispatch_key !== run.dispatch_key ||
        input.owner.owner_id !== task.owner_id ||
        input.owner.owner_ref !== task.id ||
        input.workspace_id !== identity.workspaceId ||
        (input.session_id && input.session_id !== identity.sessionId)
      )
        fail('not_found', 'Execution identity mismatch')
      return { task, run }
    }
    await repos.withTx(bound)
    const raw = await deps.execution.get({
      execution_id: identity.executionId,
      owner: { owner_id: identity.ownerId, owner_ref: identity.taskId },
    })
    // A missing/404 execution is never proof of safe completion or retry.
    const fact = raw === null ? null : ManagedExecutionSchema.parse(raw)
    await repos.withTx(async (tx) => {
      const { task, run } = await bound(tx)
      if (fact) {
        if (
          fact.id !== identity.executionId ||
          fact.session_id !== identity.sessionId ||
          fact.runtime_instance_id !== identity.runtimeInstanceId ||
          fact.workspace_id !== identity.workspaceId ||
          fact.dispatch_key !== run.dispatch_key ||
          fact.owner.owner_id !== task.owner_id ||
          fact.owner.owner_ref !== task.id
        )
          fail('invalid_transition', 'Execution fact identity mismatch')
        const lifecycle = deps.forOwner(task.owner_id).runs
        await lifecycle.project(tx, run.id, fact)
        await lifecycle.applyOutcome(tx, run.id)
      }
      await wakeTask(deps.queue, tx, task, deps.clock.now().getTime())
    })
  }
  return async (request: Request): Promise<Response> => {
    try {
      const identity = await deps.authenticate(request)
      if (!identity?.serviceId) return Response.json({ code: 'unauthorized' }, { status: 401 })
      const path = new URL(request.url).pathname
      if (request.method !== 'POST') fail('not_found', 'Internal route not found')
      let body: unknown
      try {
        body = await request.json()
      } catch {
        fail('invalid_input', 'Expected a JSON body')
      }
      if (path === '/internal/teamwork/reconcile' && identity.kind === 'scheduler') {
        const { job_id } = JobBody.parse(body)
        const persisted = await deps.loadClaimedJob(job_id, identity)
        if (!persisted || persisted.id !== job_id) fail('not_found', 'Claimed job not found')
        return Response.json(await worker(persisted))
      }
      if (path === '/internal/teamwork/execution' && identity.kind === 'execution') {
        HintBody.parse(body)
        await executionHint(identity)
        return Response.json({ status: 'accepted' }, { status: 202 })
      }
      if (path === '/internal/teamwork/resource' && identity.kind === 'resource') {
        HintBody.parse(body)
        await deps.repos.withTx(async (tx) => {
          await deps.repos.getSettings(tx, true)
          const task = await deps.repos.getTask(tx, identity.taskId, identity.ownerId, true)
          if (!task) fail('not_found', 'Task not found')
          const resource = (await deps.repos.resources(tx, task.id)).find(
            (r) => r.id === identity.resourceId,
          )
          if (
            !resource ||
            resource.replaced_by ||
            resource.state === 'orphan' ||
            resource.op_id !== identity.opId
          )
            fail('not_found', 'Resource operation not found')
          await wakeTask(deps.queue, tx, task, deps.clock.now().getTime())
        })
        return Response.json({ status: 'accepted' }, { status: 202 })
      }
      fail('not_found', 'Internal route not found')
    } catch (error) {
      if (error instanceof CommandError)
        return Response.json(error.body, { status: error.body.status })
      if (error instanceof ZodError)
        return Response.json({ code: 'invalid_input' }, { status: 400 })
      return Response.json({ code: 'unavailable' }, { status: 503 })
    }
  }
}
