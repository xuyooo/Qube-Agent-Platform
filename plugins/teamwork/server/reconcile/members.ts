import { createHash, randomUUID } from 'node:crypto'
import * as C from '../../contracts/index.js'
import { fail } from '../authz.js'
import type { Clock, LifecycleGuard, Repos, RunLifecycle } from '../ports.js'
import type { WorkspaceResources } from '../resources/member.js'
import { scope } from '../resources/storage.js'
import { allPages } from '../state-machine.js'
import { isMemberPlanFrozen } from '../tools-members.js'
import { latestCoordinator, terminalRun } from './decision.js'

interface Dependencies {
  repos: Repos
  clock: Clock
  runs: RunLifecycle
  lifecycle: LifecycleGuard
  resourcesFor: WorkspaceResources
  ownerId: string
  authorizeAssignees(tx: C.Tx, task: C.Task, workspaceIds: readonly string[]): Promise<boolean>
}

type Snapshot = { task: C.Task; items: C.WorkItem[]; runs: C.Run[] }
const system = { kind: 'system', id: 'teamwork' } as const
const failedItem = (item: C.WorkItem) => item.status === 'cancelled' || item.status === 'blocked'

export function createMemberReconciler(deps: Dependencies) {
  const { repos, clock, runs, lifecycle, resourcesFor, ownerId, authorizeAssignees } = deps
  const now = () => clock.now().toISOString()

  async function snapshot(tx: C.Tx, id: string): Promise<Snapshot | null> {
    const settings = await repos.getSettings(tx, true)
    const task = await repos.getTask(tx, id, ownerId, true)
    if (
      !task ||
      !task.workflow_snapshot ||
      task.control_intent !== 'none' ||
      settings.lifecycle === 'disabled' ||
      !['in_progress', 'ready', 'blocked'].includes(task.status) ||
      !(await isMemberPlanFrozen(repos, tx, task.id)) ||
      !(await lifecycle.canContinue(tx, task)).allowed
    )
      return null
    const history = await allPages((query) => repos.runs(tx, id, query))
    const coordinator = latestCoordinator(history)
    if (
      !coordinator?.outcome_applied_at ||
      !terminalRun(coordinator) ||
      coordinator.dispatch_epoch !== task.dispatch_epoch
    )
      return null
    // The existing coordinator retry path owns definite-not-sent retry windows.
    if (
      coordinator.status === 'failed' &&
      coordinator.failure?.safe_to_retry &&
      coordinator.next_retry_at
    )
      return null
    return { task, runs: history, items: await allPages((query) => repos.workItems(tx, id, query)) }
  }

  async function updateItem(tx: C.Tx, task: C.Task, item: C.WorkItem, patch: Partial<C.WorkItem>) {
    const next = { ...item, ...patch, version: item.version + 1, updated_at: now() }
    if (!(await repos.saveWorkItem(tx, next, item.version)))
      fail('version_conflict', 'Member work changed')
    await repos.appendEvent(tx, {
      task_id: task.id,
      actor: system,
      kind: 'work_item_changed',
      payload: {
        work_item_id: next.id,
        status: next.status,
        reason: next.blocked_reason?.code ?? null,
      },
      dedupe_key: JSON.stringify(['member-work', next.id, next.version]),
      created_at: next.updated_at,
    })
    return next
  }

  async function settleDependencies(tx: C.Tx, state: Snapshot) {
    const dependents = new Map<string, string[]>()
    const failed = new Set(
      state.items
        .filter(
          (item) =>
            item.status === 'cancelled' ||
            (item.status === 'blocked' && item.blocked_reason?.code !== 'dependency_failed'),
        )
        .map((item) => item.id),
    )
    for (const item of state.items) {
      for (const dependency of item.dependency_ids) {
        const children = dependents.get(dependency) ?? []
        children.push(item.id)
        dependents.set(dependency, children)
      }
    }
    const queue = [...failed]
    const blocked = new Set<string>()
    for (let index = 0; index < queue.length; index++) {
      for (const id of dependents.get(queue[index]) ?? []) {
        if (blocked.has(id)) continue
        blocked.add(id)
        if (!failed.has(id)) queue.push(id)
      }
    }
    for (const item of state.items) {
      const lost = blocked.has(item.id)
      if (item.status === 'ready' && lost) {
        await updateItem(tx, state.task, item, {
          status: 'blocked',
          blocked_reason: {
            code: 'dependency_failed',
            message: 'A prerequisite did not complete',
            run_id: null,
            resource_id: null,
          },
        })
      } else if (
        item.status === 'blocked' &&
        item.blocked_reason?.code === 'dependency_failed' &&
        !lost
      ) {
        await updateItem(tx, state.task, item, { status: 'ready', blocked_reason: null })
      } else if (
        item.status === 'running' &&
        !state.runs.some((run) => run.work_item_id === item.id && !terminalRun(run))
      ) {
        const previous = lastAttempt(state.runs, item.id)
        // Only an explicitly resumed control epoch can restart work stopped by a pause.
        if (
          previous?.outcome_applied_at &&
          terminalRun(previous) &&
          previous.dispatch_epoch < state.task.dispatch_epoch
        ) {
          if (previous.status === 'interrupted') {
            await updateItem(tx, state.task, item, { status: 'ready', blocked_reason: null })
          } else {
            await updateItem(tx, state.task, item, {
              status: 'blocked',
              blocked_reason: {
                code: 'execution_failed',
                message: 'The previous run settled after the control epoch changed',
                run_id: previous.id,
                resource_id: null,
              },
            })
          }
        }
      }
    }
  }

  function lastAttempt(history: C.Run[], itemId: string | null) {
    return history
      .filter((run) => run.work_item_id === itemId)
      .sort((a, b) => b.attempt - a.attempt)[0]
  }

  function eligible(state: Snapshot) {
    const active = state.runs.filter((run) => !terminalRun(run))
    const workspaces = new Set(
      active.map((run) => state.items.find((item) => item.id === run.work_item_id)?.assignee_id),
    )
    let remaining = state.task.workflow_snapshot!.max_parallel_members - active.length
    if (remaining <= 0 || active.some((run) => run.status === 'unknown')) return []
    const byId = new Map(state.items.map((item) => [item.id, item]))
    const candidates: C.WorkItem[] = []
    for (const item of state.items) {
      if (remaining <= 0) break
      if (
        item.status === 'ready' &&
        item.blocked_reason?.code !== 'member_unavailable' &&
        !workspaces.has(item.assignee_id) &&
        item.dependency_ids.every((id) => byId.get(id)?.status === 'done')
      ) {
        workspaces.add(item.assignee_id)
        candidates.push(item)
        remaining--
      }
    }
    return candidates
  }

  async function setMemberState(tx: C.Tx, task: C.Task, reason: C.Task['blocked_reason']) {
    const next: C.Task = {
      ...task,
      status: reason ? 'blocked' : 'in_progress',
      blocked_reason: reason,
      next_run_at: null,
      version: task.version + 1,
      updated_at: now(),
    }
    if (!(await repos.saveTask(tx, next, task.version))) fail('version_conflict', 'Task changed')
    await repos.appendEvent(tx, {
      task_id: task.id,
      actor: system,
      kind: 'task_changed',
      payload: { version: next.version, status: next.status },
      dedupe_key: JSON.stringify(['member-task', task.id, next.version]),
      created_at: next.updated_at,
    })
    return next
  }

  // Preserve the frozen assignment. Re-check on each sweep without marking a
  // temporary outage as a failed submission or waking the coordinator repeatedly.
  async function checkMembers(tx: C.Tx, state: Snapshot) {
    const unavailable = new Map<string, boolean>()
    for (const item of state.items) {
      if (item.status !== 'ready') continue
      const id = item.assignee_id
      if (!unavailable.has(id))
        unavailable.set(id, !(await authorizeAssignees(tx, state.task, [id])))
      const denied = unavailable.get(id)
      if (denied && item.blocked_reason?.code !== 'member_unavailable') {
        const reason = {
          code: 'member_unavailable' as const,
          message: `成员工作区 ${id} 未运行、已转移或不在当前环境。恢复后自动继续，也可取消任务。`,
          run_id: null,
          resource_id: null,
        }
        Object.assign(item, await updateItem(tx, state.task, item, { blocked_reason: reason }))
      } else if (!denied && item.blocked_reason?.code === 'member_unavailable') {
        Object.assign(item, await updateItem(tx, state.task, item, { blocked_reason: null }))
      }
    }
    const reason = state.items.find(
      (i) => i.required && i.blocked_reason?.code === 'member_unavailable',
    )?.blocked_reason
    const task = state.task
    if (task.blocked_reason?.code === 'member_unavailable' && !reason)
      await setMemberState(tx, task, null)
    else if (
      reason &&
      state.runs.every(terminalRun) &&
      !eligible(state).length &&
      (!task.blocked_reason || task.blocked_reason.code === 'member_unavailable') &&
      task.blocked_reason?.message !== reason.message
    )
      await setMemberState(tx, task, reason)
  }
  async function prepareTask(tx: C.Tx, task: C.Task): Promise<C.Task | null> {
    if (!task.blocked_reason && task.status !== 'blocked') return task
    if (
      task.blocked_reason &&
      !['execution_unknown', 'execution_failed', 'waiting_resource', 'member_unavailable'].includes(
        task.blocked_reason.code,
      )
    )
      return null
    return setMemberState(tx, task, null)
  }

  async function claim(tx: C.Tx, state: Snapshot, item: C.WorkItem | null) {
    const task = await prepareTask(tx, state.task)
    if (!task) return false
    const itemId = item?.id ?? null
    const run = C.RunSchema.parse({
      id: randomUUID(),
      task_id: task.id,
      work_item_id: itemId,
      kind: item ? 'member' : 'coordinator',
      attempt: (lastAttempt(state.runs, itemId)?.attempt ?? 0) + 1,
      dispatch_key: randomUUID(),
      dispatch_epoch: task.dispatch_epoch,
      execution_id: null,
      session_id: null,
      status: 'queued',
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
    if (!(await runs.claim(tx, run))) return false
    if (item) await updateItem(tx, task, item, { status: 'running', blocked_reason: null })
    return true
  }

  async function summarize(tx: C.Tx, state: Snapshot): Promise<void> {
    if (state.runs.some((run) => !terminalRun(run))) return
    const settled = state.items.filter((item) => item.status === 'submitted' || failedItem(item))
    const allRequiredDone = state.items.every((item) => !item.required || item.status === 'done')
    const inputs = await repos.pendingInputs(tx, state.task.id)
    if (!settled.length && !allRequiredDone && !inputs.length) return
    const graph = createHash('sha256')
      .update(
        JSON.stringify(
          state.items.map((item) => [item.id, item.version, item.status, item.result_run_id]),
        ),
      )
      .digest('hex')
    const milestone = inputs.length
      ? createHash('sha256')
          .update(JSON.stringify([graph, inputs.map((input) => input.id)]))
          .digest('hex')
      : graph
    const scope = `teamwork:member-summary:${state.task.id}`
    if (await repos.getCommand(tx, scope, milestone)) return
    if (!(await claim(tx, state, null))) return
    const time = now()
    const receipt = {
      scope_key: scope,
      request_id: milestone,
      payload_hash: milestone,
      actor: system,
      status: 'accepted' as const,
      response: { task_id: state.task.id },
      created_at: time,
      completed_at: time,
    }
    if (!(await repos.claimCommand(tx, receipt)))
      fail('idempotency_conflict', 'Member summary already queued')
    if (graph !== milestone)
      await repos.claimCommand(tx, { ...receipt, request_id: graph, payload_hash: graph })
  }

  return async function advance(taskId: string): Promise<boolean> {
    const initial = await repos.withTx(async (tx) => {
      const state = await snapshot(tx, taskId)
      if (!state) return null
      await checkMembers(tx, state)
      await settleDependencies(tx, state)
      return snapshot(tx, taskId)
    })
    if (!initial) return false

    // A workspace can be reused. Freeze each submitted run before another
    // writer starts, then keep the snapshot reference across mount restores.
    for (const item of initial.items) {
      if (item.status !== 'submitted' || !item.submission?.artifact_ids.length) continue
      const submission = item.submission
      const saved = await repos.withTx(async (tx) => {
        const row = (await repos.resources(tx, taskId)).find(
          (r) => r.workspace_id === item.assignee_id && !r.replaced_by && r.state !== 'orphan',
        )
        return row && (await repos.getCommand(tx, scope(row.id), `delivery:${submission.run_id}`))
      })
      if (saved) continue
      if (initial.runs.some((r) => !terminalRun(r))) return true
      const result = await resourcesFor(item.assignee_id).seal({
        task_id: taskId,
        submission,
        actor: { kind: 'owner', id: ownerId },
      })
      if (result.state !== 'ready') {
        if (result.state === 'blocked' && result.resources.some((r) => r.state === 'sealed')) {
          await repos.withTx(async (tx) => {
            const current = await snapshot(tx, taskId)
            const live = current?.items.find((i) => i.id === item.id)
            if (current && live?.status === 'submitted' && live.result_run_id === submission.run_id)
              await updateItem(tx, current.task, live, {
                status: 'blocked',
                blocked_reason: {
                  code: 'execution_failed',
                  message: '成员交付文件未通过封存校验，请返工后重新提交',
                  run_id: submission.run_id,
                  resource_id: null,
                },
              })
          })
        }
        return true
      }
    }
    // A coordinator may also have run a member item on its own workspace.
    const coordinatorMount = await repos.withTx(async (tx) =>
      (await repos.resources(tx, taskId)).find(
        (r) =>
          r.workspace_id === initial.task.coordinator_id && r.state === 'sealed' && !r.replaced_by,
      ),
    )
    if (
      coordinatorMount &&
      (await resourcesFor(initial.task.coordinator_id).restore(taskId)).state !== 'ready'
    )
      return true
    for (const candidate of eligible(initial)) {
      const allowed = await repos.withTx(async (tx) => {
        const state = await snapshot(tx, taskId)
        return (
          state &&
          eligible(state).some((item) => item.id === candidate.id) &&
          (await authorizeAssignees(tx, state.task, [candidate.assignee_id]))
        )
      })
      if (!allowed) continue
      const manager = resourcesFor(candidate.assignee_id)
      let resource = await manager.prepare(taskId)
      if (resource.resources.some((row) => row.state === 'released' || row.state === 'sealed'))
        resource = await manager.restore(taskId)
      if (resource.state !== 'ready') continue
      await repos.withTx(async (tx) => {
        const state = await snapshot(tx, taskId)
        if (!state) return
        const item = eligible(state).find((item) => item.id === candidate.id)
        if (
          !item ||
          item.assignee_id !== candidate.assignee_id ||
          !(await authorizeAssignees(tx, state.task, [item.assignee_id]))
        )
          return
        const current = (await repos.resources(tx, taskId)).find(
          (row) =>
            row.workspace_id === item.assignee_id &&
            row.type === 'mount' &&
            !row.replaced_by &&
            row.state === 'ready',
        )
        if (
          !current?.external_id ||
          current.observed_mode !== 'read_write' ||
          !resource.resources.some(
            (row) => row.id === current.id && row.version === current.version,
          )
        )
          return
        await claim(tx, state, item)
      })
    }
    await repos.withTx(async (tx) => {
      const state = await snapshot(tx, taskId)
      if (state) await summarize(tx, state)
    })
    return true
  }
}
