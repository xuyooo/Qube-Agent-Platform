import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import * as C from '../../contracts/index.js'
import { fail } from '../authz.js'
import type {
  Clock,
  LifecycleGuard,
  QueuePort,
  Reconciler,
  Repos,
  ResourceManager,
  RunLifecycle,
} from '../ports.js'
import type { WorkspaceResources } from '../resources/member.js'
import { allPages } from '../state-machine.js'
import {
  type Snapshot,
  currentResources,
  decide,
  latestCoordinator,
  summarize,
  terminalRun,
} from './decision.js'
import { wakeTask } from './wake.js'

export interface ReconcileDependencies {
  repos: Repos
  queue: QueuePort
  clock: Clock
  lifecycle: LifecycleGuard
  runs: RunLifecycle
  resources: ResourceManager
  resourcesFor?: WorkspaceResources
  advanceMembers?(taskId: string): Promise<boolean>
  /** Captured from the durable queue/Host, never raw HTTP JSON. */
  ownerId: string
}
const actor = { id: 'teamwork', kind: 'system' as const }
const LeaseSchema = z.strictObject({
  token: C.IdSchema,
  until: C.TimestampSchema,
  active: z.boolean(),
  dispatch_epoch: C.VersionSchema,
})
const leaseScope = (taskId: string) => `teamwork:reconcile:${taskId}`

export function createReconciler(deps: ReconcileDependencies): Reconciler {
  const { repos, queue, clock, runs, resources } = deps
  if (!deps.ownerId) throw new Error('Trusted owner is required')
  const now = () => clock.now().toISOString()
  async function locked(tx: C.Tx, id: string) {
    await repos.getSettings(tx, true)
    const task = await repos.getTask(tx, id, deps.ownerId, true)
    if (!task) fail('not_found', 'Task not found')
    return task
  }
  async function save(tx: C.Tx, task: C.Task, patch: Partial<C.Task>): Promise<C.Task> {
    if (
      Object.entries(patch).every(([key, value]) =>
        isDeepStrictEqual(task[key as keyof C.Task], value),
      )
    )
      return task
    const next = { ...task, ...patch, version: task.version + 1, updated_at: now() }
    if (!(await repos.saveTask(tx, next, task.version))) fail('version_conflict', 'Task changed')
    await repos.appendEvent(tx, {
      task_id: task.id,
      kind: 'task_changed',
      actor,
      payload: {
        phase: 'reconcile',
        version: next.version,
        status: next.status,
        control_intent: next.control_intent,
      },
      dedupe_key: JSON.stringify(['reconcile-task', task.id, next.version]),
      created_at: now(),
    })
    await wakeTask(queue, tx, next, clock.now().getTime())
    return next
  }
  async function snapshot(tx: C.Tx, task: C.Task): Promise<Snapshot> {
    return {
      task,
      runs: await allPages((q) => repos.runs(tx, task.id, q)),
      resources: currentResources(await repos.resources(tx, task.id)),
      hasPendingInputs:
        task.control_intent === 'none' &&
        (task.status === 'in_progress' || task.blocked_reason?.code === 'review_failed') &&
        (await repos.pendingInputs(tx, task.id)).length > 0,
    }
  }
  async function owns(tx: C.Tx, task: C.Task, token: string) {
    const record = await repos.getCommand(tx, leaseScope(task.id), 'lease')
    if (!record || record.status !== 'pending') return false
    const lease = LeaseSchema.parse(record.response)
    return lease.active && lease.token === token
  }
  async function acquire(job: C.ReconcileJob) {
    return repos.withTx(async (tx) => {
      const task = await locked(tx, job.task_id)
      const old = await repos.getCommand(tx, leaseScope(task.id), 'lease')
      const previous = old ? LeaseSchema.parse(old.response) : null
      // A new control epoch can interrupt a hung earlier pass immediately. This
      // lease only coalesces work; T2/T3 remain the authority for side-effect safety.
      if (
        old?.status === 'pending' &&
        previous?.active &&
        previous.dispatch_epoch === task.dispatch_epoch &&
        Date.parse(previous.until) > clock.now().getTime()
      ) {
        const due = await wakeTask(
          queue,
          tx,
          task,
          clock.now().getTime(),
          Date.parse(previous.until),
        )
        return { token: null, task, due }
      }
      const token = randomUUID()
      const record: C.CommandRecord = {
        scope_key: leaseScope(task.id),
        request_id: 'lease',
        payload_hash: 'teamwork-reconcile-lease-v1',
        actor,
        status: 'pending',
        response: {
          token,
          active: true,
          dispatch_epoch: task.dispatch_epoch,
          until: new Date(clock.now().getTime() + 60_000).toISOString(),
        },
        created_at: old?.created_at ?? now(),
        completed_at: null,
      }
      if (old) await repos.saveCommand(tx, record)
      else if (!(await repos.claimCommand(tx, record)))
        fail('version_conflict', 'Reconcile claim changed')
      return { token, task, due: null }
    })
  }
  async function block(
    id: string,
    token: string,
    before: C.Task,
    code: NonNullable<C.Task['blocked_reason']>['code'],
    message: string,
  ) {
    await repos.withTx(async (tx) => {
      const task = await locked(tx, id)
      if (!(await owns(tx, task, token)) || task.version !== before.version) return
      await save(tx, task, {
        status: 'blocked',
        next_run_at: null,
        blocked_reason: { code, message, run_id: task.result_run_id, resource_id: null },
      })
    })
  }
  const coordinatorResources = (state: Snapshot) =>
    state.resources.filter((resource) => resource.workspace_id === state.task.coordinator_id)

  async function releaseMounts(state: Snapshot, mounts: C.Resource[]) {
    const released: C.Resource[] = []
    for (const row of mounts) {
      const manager =
        row.workspace_id === state.task.coordinator_id
          ? resources
          : row.workspace_id && deps.resourcesFor
            ? deps.resourcesFor(row.workspace_id)
            : null
      if (!manager) return null
      const result = await manager.release(state.task.id)
      if (
        result.state !== 'ready' ||
        !result.resources.some((value) => value.id === row.id && value.state === 'released')
      )
        return null
      released.push(...result.resources)
    }
    return released
  }

  function sameResources(left: C.Resource[], right: C.Resource[]) {
    return (
      left.length === right.length &&
      left.every((row) => right.some((other) => isDeepStrictEqual(row, other)))
    )
  }

  async function release(state: Snapshot, token: string) {
    const result = await releaseMounts(state, state.resources)
    if (!result) return
    await repos.withTx(async (tx) => {
      const task = await locked(tx, state.task.id)
      if (
        !(await owns(tx, task, token)) ||
        task.version !== state.task.version ||
        !['pause', 'cancel'].includes(task.control_intent) ||
        (await repos.activeRuns(tx, task.id)).length
      )
        return
      const current = currentResources(await repos.resources(tx, task.id))
      if (
        !sameResources(current, currentResources(result)) ||
        current.some((r) => r.state !== 'released')
      )
        return
      await save(
        tx,
        task,
        task.control_intent === 'cancel'
          ? {
              status: 'cancelled',
              control_intent: 'none',
              blocked_reason: null,
              next_run_at: null,
              ended_at: now(),
              resources: summarize(current),
            }
          : {
              status: 'blocked',
              blocked_reason: {
                code: 'paused',
                message: 'Task paused',
                run_id: null,
                resource_id: null,
              },
              next_run_at: null,
              resources: summarize(current),
            },
      )
    })
  }
  async function review(state: Snapshot, run: C.Run, token: string) {
    if (!run.result) return
    const memberRows = state.resources.filter(
      (row) => row.workspace_id !== state.task.coordinator_id,
    )
    const released = await releaseMounts(state, memberRows)
    if (!released) return
    const result = await resources.seal({
      task_id: state.task.id,
      submission: run.result,
      actor: { kind: 'owner', id: deps.ownerId },
    })
    if (result.state !== 'ready') {
      if (result.state === 'blocked')
        await block(
          state.task.id,
          token,
          state.task,
          'review_failed',
          'Submission sealing or fresh verification is not ready',
        )
      return
    }
    await repos.withTx(async (tx) => {
      const task = await locked(tx, state.task.id)
      if (!(await owns(tx, task, token)) || task.version !== state.task.version) return
      const current = await snapshot(tx, task)
      const decision = decide(current, clock.now().getTime())
      if (
        decision.action !== 'review' ||
        !isDeepStrictEqual(decision.run, run) ||
        !sameResources(current.resources, currentResources([...result.resources, ...released])) ||
        !coordinatorResources(current).length ||
        coordinatorResources(current).some(
          (r) => r.state !== 'sealed' || r.observed_mode !== 'read_only',
        )
      )
        return
      const items = await allPages((q) => repos.workItems(tx, task.id, q))
      if (items.some((i) => i.required && i.status !== 'done')) return
      await save(tx, task, {
        status: 'in_review',
        control_intent: 'none',
        blocked_reason: null,
        next_run_at: null,
        resources: summarize(current.resources),
      })
    })
  }
  async function prepare(state: Snapshot, retry: boolean, token: string) {
    const allowed = await repos.withTx(async (tx) => {
      const task = await locked(tx, state.task.id)
      const settings = await repos.getSettings(tx, false)
      return (
        (await owns(tx, task, token)) &&
        task.version === state.task.version &&
        settings.lifecycle !== 'disabled' &&
        (await deps.lifecycle.canContinue(tx, task)).allowed
      )
    })
    if (!allowed) return
    const restore = coordinatorResources(state).some(
      (r) => r.state === 'sealed' || r.state === 'released',
    )
    const result = await (restore
      ? resources.restore(state.task.id)
      : resources.prepare(state.task.id))
    if (result.state !== 'ready') {
      // Preserve execution failure/retry evidence while resources recover.
      if (!retry)
        await block(
          state.task.id,
          token,
          state.task,
          result.state === 'uncertain'
            ? 'resource_uncertain'
            : result.state === 'blocked'
              ? 'resource_failed'
              : 'waiting_resource',
          'Coordinator resources are not ready',
        )
      return
    }
    await repos.withTx(async (tx) => {
      let task = await locked(tx, state.task.id)
      if (!(await owns(tx, task, token)) || task.version !== state.task.version) return
      const current = await snapshot(tx, task)
      const decision = decide(current, clock.now().getTime())
      if (
        decision.action !== 'prepare' ||
        decision.retry !== retry ||
        !sameResources(coordinatorResources(current), currentResources(result.resources)) ||
        coordinatorResources(current).length !== 1 ||
        coordinatorResources(current).some(
          (row) =>
            row.type !== 'mount' ||
            !row.external_id ||
            row.state !== 'ready' ||
            row.observed_mode !== 'read_write' ||
            !!row.error,
        ) ||
        !(await deps.lifecycle.canContinue(tx, task)).allowed
      )
        return
      const previous = latestCoordinator(current.runs)
      // T2 requires the preceding terminal outcome to be applied before a new claim.
      if (previous && (!terminalRun(previous) || !previous.outcome_applied_at)) return
      if (!retry)
        task = await save(tx, task, {
          status: 'ready',
          blocked_reason: null,
          next_run_at: null,
          resources: summarize(current.resources),
        })
      const run = C.RunSchema.parse({
        id: randomUUID(),
        task_id: task.id,
        work_item_id: null,
        kind: 'coordinator',
        attempt: (previous?.attempt ?? 0) + 1,
        dispatch_key: randomUUID(),
        dispatch_epoch: task.dispatch_epoch + (retry ? 1 : 0),
        status: 'queued',
        execution_id: null,
        session_id: null,
        applied_exec_seq: 0,
        result: null,
        pending_resolution: null,
        outcome_applied_at: null,
        failure: null,
        next_retry_at: null,
        created_at: now(),
        started_at: null,
        ended_at: null,
        last_event_at: null,
      })
      if (!(await runs.claim(tx, run))) fail('version_conflict', 'Coordinator claim changed')
      if (retry)
        await save(tx, task, {
          status: 'ready',
          blocked_reason: null,
          next_run_at: null,
          dispatch_epoch: run.dispatch_epoch,
          resources: summarize(current.resources),
        })
    })
  }
  async function step(id: string, token: string) {
    let state = await repos.withTx(async (tx) => {
      let task = await locked(tx, id)
      if (!(await owns(tx, task, token))) return null
      const history = await allPages((q) => repos.runs(tx, id, q))
      for (const run of history)
        if (terminalRun(run) && !run.outcome_applied_at) await runs.applyOutcome(tx, run.id)
      task = await locked(tx, id)
      return snapshot(tx, task)
    })
    if (!state) return
    if (state.task.control_intent === 'none' && (await deps.advanceMembers?.(id))) {
      state = await repos.withTx(async (tx) => {
        const task = await locked(tx, id)
        return (await owns(tx, task, token)) ? snapshot(tx, task) : null
      })
      if (!state || (state.task.control_intent === 'none' && state.runs.every(terminalRun))) return
    }
    const decision = decide(state, clock.now().getTime())
    switch (decision.action) {
      case 'runs':
        for (const run of decision.runs) {
          // Each T2 method rechecks current control/identity under its own lock.
          if (run.pending_resolution) await runs.resolve(run.id)
          else if (['pause', 'cancel'].includes(state.task.control_intent))
            await runs.interrupt(run.id, `control:${run.id}:${state.task.dispatch_epoch}`)
          else await runs.dispatch(run.id)
        }
        break
      case 'release':
        await release(state, token)
        break
      case 'review':
        await review(state, decision.run, token)
        break
      case 'prepare':
        await prepare(state, decision.retry, token)
        break
      case 'block':
        await block(id, token, state.task, decision.code, decision.message)
        break
      case 'idle':
        break
    }
  }
  async function finish(
    id: string,
    token: string,
    failed: boolean,
    initialVersion: number,
  ): Promise<C.ReconcileOutcome> {
    return repos.withTx<C.ReconcileOutcome>(async (tx) => {
      let task = await locked(tx, id)
      if (!(await owns(tx, task, token)))
        return { task_id: id, state: 'idle', next_run_at: task.next_run_at }
      const state = await snapshot(tx, task)
      task = await save(tx, task, { resources: summarize(state.resources) })
      const record = await repos.getCommand(tx, leaseScope(id), 'lease')
      if (!record) fail('invalid_transition', 'Missing reconcile claim')
      // D1 completed command responses are immutable. This internal coordination
      // record stays pending and mutable, separate from user idempotency scopes.
      await repos.saveCommand(tx, {
        ...record,
        response: { ...LeaseSchema.parse(record.response), active: false, until: now() },
      })
      const active = state.runs.some((r) => !terminalRun(r))
      const settled =
        ['done', 'cancelled', 'in_review'].includes(task.status) ||
        (task.status === 'backlog' && task.control_intent === 'none') ||
        (task.control_intent === 'pause' &&
          task.blocked_reason?.code === 'paused' &&
          state.resources.every((r) => r.state === 'released'))
      let due: string | null = null
      if (active || !settled || failed)
        due = await wakeTask(
          queue,
          tx,
          task,
          clock.now().getTime(),
          task.next_run_at ? Date.parse(task.next_run_at) : clock.now().getTime(),
        )
      return {
        task_id: id,
        state:
          task.status === 'blocked'
            ? 'blocked'
            : task.version !== initialVersion
              ? 'progressed'
              : 'idle',
        next_run_at: due,
      }
    })
  }
  return {
    async reconcile(raw) {
      const job = C.ReconcileJobSchema.parse(raw)
      if (job.owner_id !== deps.ownerId) fail('not_found', 'Job owner mismatch')
      if (job.not_before && Date.parse(job.not_before) > clock.now().getTime())
        return repos.withTx<C.ReconcileOutcome>(async (tx) => {
          const task = await locked(tx, job.task_id)
          const due = await wakeTask(
            queue,
            tx,
            task,
            clock.now().getTime(),
            Date.parse(job.not_before!),
          )
          return { task_id: task.id, state: 'idle', next_run_at: due }
        })
      const claimed = await acquire(job)
      if (!claimed.token) return { task_id: job.task_id, state: 'idle', next_run_at: claimed.due }
      try {
        await step(job.task_id, claimed.token)
      } catch (error) {
        await finish(job.task_id, claimed.token, true, claimed.task.version)
        throw error // Durable queue retains its own retry/dead-letter policy.
      }
      return finish(job.task_id, claimed.token, false, claimed.task.version)
    },
  }
}
