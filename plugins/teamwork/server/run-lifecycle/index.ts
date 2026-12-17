import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import * as E from '../../../../internal/types/managed-execution.js'
import * as C from '../../contracts/index.js'
import { fail } from '../authz.js'
import type {
  Clock,
  ExecutionPort,
  LifecycleGuard,
  QueuePort,
  Repos,
  RunLifecycle,
} from '../ports.js'
import { allPages } from '../state-machine.js'

export interface RunDependencies {
  repos: Repos
  execution: ExecutionPort
  queue: QueuePort
  clock: Clock
  lifecycle: LifecycleGuard
  /** Trusted request/job owner scope. Create one factory per owner, not from HTTP body. */
  ownerId: string
  /** Host/T4 resolves the target and prompt outside the transaction, without Core I/O. */
  buildInput(
    task: C.Task,
    run: C.Run,
  ): Promise<
    Pick<E.PrepareExecutionInput, 'expected_runtime_instance_id' | 'prompt' | 'session_id'> & {
      inputIds?: string[]
    }
  >
}

const ended = (run: C.Run) => E.TERMINAL_EXECUTION_STATUSES.some((s) => s === run.status)
const closed = (task: C.Task) => task.status === 'done' || task.status === 'cancelled'
const actor = { id: 'teamwork', kind: 'system' as const }
const scope = (id: string) => `teamwork:run:${id}`
const owner = (task: C.Task) => ({ owner_id: task.owner_id, owner_ref: task.id })
const retrySeconds = [10, 30, 120]

/** All mutations serialize on Task; calls taking Settings always take it first. */
export function createRunLifecycle(deps: RunDependencies): RunLifecycle {
  const { repos, execution, queue, clock } = deps
  const now = () => clock.now().toISOString()
  async function taskFor(tx: C.Tx, taskId: string) {
    const task = await repos.getTask(tx, taskId, deps.ownerId, true)
    if (!task) fail('not_found', 'Task not found')
    return task
  }
  async function locked(tx: C.Tx, id: string) {
    const hint = await repos.getRun(tx, id)
    if (!hint) fail('not_found', 'Run not found')
    const task = await taskFor(tx, hint.task_id)
    const run = await repos.getRun(tx, id)
    if (!run || run.task_id !== task.id) fail('not_found', 'Run not found')
    return { task, run }
  }
  async function save(tx: C.Tx, run: C.Run, seq: number) {
    if (!(await repos.saveRun(tx, run, seq))) fail('version_conflict', 'Run changed')
  }
  async function saveTask(tx: C.Tx, task: C.Task, patch: Partial<C.Task>) {
    if (
      !(await repos.saveTask(
        tx,
        { ...task, ...patch, version: task.version + 1, updated_at: now() },
        task.version,
      ))
    )
      fail('version_conflict', 'Task changed')
  }
  async function workspace(tx: C.Tx, task: C.Task, run: C.Run) {
    if (!run.work_item_id) return task.coordinator_id
    const item = await repos.getWorkItem(tx, run.work_item_id)
    if (!item || item.task_id !== task.id)
      fail('invalid_transition', 'Work item does not belong to task')
    return item.assignee_id
  }
  async function history(tx: C.Tx, run: C.Run) {
    return (await allPages((query) => repos.runs(tx, run.task_id, query))).filter(
      (r) => r.work_item_id === run.work_item_id,
    )
  }
  async function latest(tx: C.Tx, run: C.Run) {
    return !(await history(tx, run)).some((r) => r.attempt > run.attempt)
  }
  async function event(tx: C.Tx, run: C.Run, phase: string, payload: C.Event['payload'] = {}) {
    await repos.appendEvent(tx, {
      task_id: run.task_id,
      kind: 'run_changed',
      actor,
      payload: { run_id: run.id, phase, ...payload },
      dedupe_key: JSON.stringify(['run', run.id, phase]),
      created_at: now(),
    })
  }
  async function wake(
    tx: C.Tx,
    task: C.Task,
    run: C.Run,
    phase: string,
    due: string | null = null,
  ) {
    await queue.enqueue(tx, {
      task_id: task.id,
      owner_id: task.owner_id,
      reason: 'execution',
      dedupe_key: JSON.stringify(['run', run.id, phase]),
      not_before: due,
    })
  }
  async function record(
    tx: C.Tx,
    run: C.Run,
    request: string,
    response: C.CommandRecord['response'],
  ) {
    return repos.claimCommand(tx, {
      scope_key: scope(run.id),
      request_id: request,
      actor,
      status: 'accepted',
      response,
      payload_hash: createHash('sha256').update(JSON.stringify(response)).digest('hex'),
      created_at: now(),
      completed_at: now(),
    })
  }
  async function inputFor(tx: C.Tx, run: C.Run) {
    const receipt = await repos.getCommand(tx, scope(run.id), 'prepare')
    return receipt ? E.PrepareExecutionInputSchema.parse(receipt.response) : null
  }
  async function claim(tx: C.Tx, value: C.Run) {
    const run = C.RunSchema.parse(value)
    const task = await taskFor(tx, run.task_id)
    if (closed(task) || task.control_intent !== 'none' || !task.workflow_snapshot) return false
    if (
      run.status !== 'queued' ||
      run.execution_id ||
      run.session_id ||
      run.applied_exec_seq !== 0 ||
      run.result ||
      run.failure ||
      run.pending_resolution ||
      run.outcome_applied_at ||
      run.next_retry_at ||
      run.started_at ||
      run.ended_at ||
      run.last_event_at ||
      (run.kind === 'coordinator') !== (run.work_item_id === null)
    )
      return false
    await workspace(tx, task, run)
    if (run.work_item_id && (await repos.getWorkItem(tx, run.work_item_id))?.status !== 'ready')
      return false
    const previous = (await history(tx, run)).sort((a, b) => b.attempt - a.attempt)[0]
    if (run.attempt !== (previous?.attempt ?? 0) + 1) return false
    // T1 retry increments its in-memory Task before claim and saves it afterwards.
    const retry =
      !run.work_item_id &&
      run.dispatch_epoch === task.dispatch_epoch + 1 &&
      task.status === 'blocked' &&
      task.blocked_reason?.code === 'execution_failed' &&
      previous &&
      ended(previous) &&
      previous.failure?.safe_to_retry &&
      previous.outcome_applied_at &&
      !previous.pending_resolution
    if (
      !retry &&
      (run.dispatch_epoch !== task.dispatch_epoch ||
        !['ready', 'in_progress'].includes(task.status))
    )
      return false
    if (previous && (!ended(previous) || !previous.outcome_applied_at)) return false
    if (!(await repos.insertRun(tx, run))) return false
    await event(tx, run, 'claimed')
    await wake(tx, task, run, 'claimed')
    return true
  }
  async function project(tx: C.Tx, id: string, raw: E.ManagedExecution): Promise<C.Run> {
    const fact = E.ManagedExecutionSchema.parse(raw)
    const { task, run } = await locked(tx, id)
    const input = await inputFor(tx, run)
    if (
      fact.dispatch_key !== run.dispatch_key ||
      fact.owner.owner_id !== task.owner_id ||
      fact.owner.owner_ref !== task.id ||
      fact.workspace_id !== (await workspace(tx, task, run)) ||
      (run.execution_id && run.execution_id !== fact.id) ||
      (run.session_id && run.session_id !== fact.session_id) ||
      (input &&
        (input.expected_runtime_instance_id !== fact.runtime_instance_id ||
          (input.session_id && input.session_id !== fact.session_id)))
    )
      fail('invalid_transition', 'Execution identity mismatch')
    // Terminal rows absorb even a later contradictory terminal fact.
    if (ended(run)) return run
    const first = run.execution_id === null && run.applied_exec_seq === 0 && run.status === 'queued'
    if (
      fact.last_seq <= run.applied_exec_seq &&
      !(first && fact.last_seq === 0 && fact.status === 'queued' && fact.send_state === 'not_sent')
    )
      return run
    if (!fact.session_id || !fact.runtime_instance_id)
      fail('invalid_transition', 'Execution identity incomplete')
    const binding = await repos.getSession(tx, fact.session_id)
    if (
      binding &&
      (binding.task_id !== task.id ||
        binding.work_item_id !== run.work_item_id ||
        binding.workspace_id !== fact.workspace_id ||
        binding.role !== run.kind)
    )
      fail('invalid_transition', 'Session binding mismatch')
    // A delayed fact for an old run may not steal a session from a newer turn.
    const current = await latest(tx, run)
    if (!binding || binding.current_run_id === run.id || current) {
      await repos.bindSession(tx, {
        session_id: fact.session_id,
        task_id: task.id,
        work_item_id: run.work_item_id,
        workspace_id: fact.workspace_id,
        role: run.kind,
        current_run_id: run.id,
        created_at: binding?.created_at ?? now(),
      })
    }
    const safe =
      fact.status === 'failed' &&
      !!fact.failure?.retryable &&
      fact.failure.definitely_not_sent &&
      !fact.resolution &&
      ['not_sent', 'fenced'].includes(fact.send_state)
    const seconds = safe ? retrySeconds[run.attempt - 1] : undefined
    const next: C.Run = {
      ...run,
      execution_id: fact.id,
      session_id: fact.session_id,
      status: fact.status,
      applied_exec_seq: fact.last_seq,
      started_at: fact.started_at,
      ended_at: fact.ended_at,
      last_event_at: fact.last_event_at,
      failure: fact.failure
        ? { code: fact.failure.code, message: fact.failure.message, safe_to_retry: safe }
        : null,
      next_retry_at:
        seconds === undefined
          ? null
          : new Date(clock.now().getTime() + seconds * 1000).toISOString(),
      pending_resolution: E.TERMINAL_EXECUTION_STATUSES.some((s) => s === fact.status)
        ? null
        : run.pending_resolution,
    }
    await save(tx, next, run.applied_exec_seq)
    if (
      current &&
      !closed(task) &&
      task.control_intent === 'none' &&
      run.dispatch_epoch === task.dispatch_epoch &&
      (!task.blocked_reason ||
        ['execution_unknown', 'execution_failed'].includes(task.blocked_reason.code))
    ) {
      if (fact.status === 'unknown')
        await saveTask(tx, task, {
          status: 'blocked',
          next_run_at: null,
          blocked_reason: {
            code: 'execution_unknown',
            message: 'Execution requires authoritative evidence',
            run_id: id,
            resource_id: null,
          },
        })
      else if (['running', 'waiting_input', 'starting'].includes(fact.status))
        await saveTask(tx, task, { status: 'in_progress', blocked_reason: null, next_run_at: null })
    }
    await event(tx, next, `project:${fact.last_seq}`, {
      status: next.status,
      execution_id: fact.id,
    })
    await wake(tx, task, next, `project:${fact.last_seq}`)
    return next
  }
  async function applyOutcome(tx: C.Tx, id: string) {
    const { task, run } = await locked(tx, id)
    if (!ended(run) || run.outcome_applied_at) return false
    const current = await latest(tx, run)
    const eligible =
      current &&
      !closed(task) &&
      task.control_intent === 'none' &&
      run.dispatch_epoch === task.dispatch_epoch
    if (eligible && run.work_item_id) {
      const item = await repos.getWorkItem(tx, run.work_item_id)
      if (!item || item.task_id !== task.id) fail('invalid_transition', 'Work item mismatch')
      if (!['done', 'cancelled'].includes(item.status)) {
        const submitted = run.status === 'succeeded' && run.result?.run_id === run.id
        if (
          !(await repos.saveWorkItem(
            tx,
            {
              ...item,
              version: item.version + 1,
              updated_at: now(),
              status: submitted ? 'submitted' : 'blocked',
              submission: submitted ? run.result : item.submission,
              result_run_id: submitted ? run.id : item.result_run_id,
              blocked_reason: submitted
                ? null
                : {
                    code: 'execution_failed',
                    message: 'Run ended without an accepted submission',
                    run_id: run.id,
                    resource_id: null,
                  },
            },
            item.version,
          ))
        )
          fail('version_conflict', 'Work item changed')
      }
    } else if (
      eligible &&
      !run.work_item_id &&
      (!task.blocked_reason ||
        ['execution_unknown', 'execution_failed'].includes(task.blocked_reason.code))
    ) {
      if (run.status !== 'succeeded')
        await saveTask(tx, task, {
          status: 'blocked',
          blocked_reason: {
            code: 'execution_failed',
            message: run.failure?.message || 'Execution stopped',
            run_id: run.id,
            resource_id: null,
          },
          next_run_at: run.next_retry_at,
        })
      else
        await saveTask(tx, task, { status: 'in_progress', blocked_reason: null, next_run_at: null })
    }
    if (run.kind === 'coordinator' && run.status === 'succeeded' && current) {
      const inputs = await repos.getCommand(tx, scope(run.id), 'prepare-inputs')
      const raw = inputs?.response
      const ids =
        raw && typeof raw === 'object' && !Array.isArray(raw) && Array.isArray(raw.ids)
          ? raw.ids.filter((id): id is string => typeof id === 'string')
          : []
      if (ids?.length) await repos.consumeInputs(tx, task.id, ids, run.id)
    }
    // Task control/resource convergence belongs to T5/T3; never turn execution success into done.
    await save(tx, { ...run, outcome_applied_at: now() }, run.applied_exec_seq)
    await event(tx, run, 'outcome', { status: run.status, current, business_applied: eligible })
    await wake(tx, task, run, 'outcome', eligible ? run.next_retry_at : null)
    return true
  }
  async function ingest(id: string, fact: E.ManagedExecution) {
    return repos.withTx(async (tx) => {
      await project(tx, id, fact)
      await applyOutcome(tx, id)
      return locked(tx, id)
    })
  }
  async function snapshot(id: string) {
    return repos.withTx(async (tx) => {
      const state = await locked(tx, id)
      return {
        ...state,
        input: await inputFor(tx, state.run),
        mustInterrupt: await mustInterrupt(tx, state.task, state.run),
      }
    })
  }
  async function prepareState(tx: C.Tx, id: string, interruptRequest?: string) {
    const settings = await repos.getSettings(tx, true)
    const { task, run } = await locked(tx, id)
    const input = await inputFor(tx, run)
    if (ended(run) || input) return { task, run, input }
    // Every Core prepare call requires a committed, retained prepare record.
    // Its absence proves no call was attempted only for a pristine local claim.
    if (
      run.status !== 'queued' ||
      run.execution_id !== null ||
      run.session_id !== null ||
      run.applied_exec_seq !== 0 ||
      run.started_at ||
      run.ended_at ||
      run.last_event_at ||
      run.result ||
      run.failure ||
      run.pending_resolution ||
      run.outcome_applied_at ||
      run.next_retry_at ||
      (await repos.getCommand(tx, scope(id), 'dispatch')) ||
      (await repos.getCommand(tx, scope(id), 'dispatch-uncertain')) ||
      (await allPages((query) => repos.sessions(tx, task.id, query))).some(
        (binding) => binding.current_run_id === id,
      )
    )
      fail('invalid_transition', 'Run without prepare input is not an unprepared claim')
    let reason: string | null = null
    if (interruptRequest !== undefined) reason = 'interrupt_requested'
    else if (stopped(task, run)) reason = 'control_changed'
    else if (settings.lifecycle === 'disabled') reason = 'disabled'
    else if (
      !['ready', 'in_progress'].includes(task.status) ||
      task.blocked_reason ||
      !(await latest(tx, run))
    )
      reason = 'ineligible'
    else if (!(await deps.lifecycle.canContinue(tx, task)).allowed) reason = 'continuation_denied'
    if (!reason) return { task, run, input }
    const evidence = {
      source: 'teamwork_unprepared_claim',
      reason,
      request_id: interruptRequest ?? null,
      dispatch_key: run.dispatch_key,
      dispatch_epoch: run.dispatch_epoch,
      task_dispatch_epoch: task.dispatch_epoch,
      control_intent: task.control_intent,
      core_prepare_attempted: false,
      recorded_at: now(),
    }
    if (!(await record(tx, run, 'stopped-before-prepare', evidence)))
      fail('invalid_transition', 'Unprepared stop evidence already exists')
    await save(
      tx,
      {
        ...run,
        status: 'interrupted',
        ended_at: evidence.recorded_at,
        failure: {
          code: 'stopped_before_prepare',
          message: 'Local claim stopped before any Core prepare attempt',
          safe_to_retry: false,
        },
      },
      run.applied_exec_seq,
    )
    // Local evidence, not a fabricated ManagedExecution or Core sequence.
    await event(tx, run, 'stopped-before-prepare', evidence)
    await wake(tx, task, run, 'stopped-before-prepare')
    await applyOutcome(tx, id)
    return { ...(await locked(tx, id)), input }
  }
  async function prepare(id: string, interruptRequest?: string) {
    let state = await repos.withTx((tx) => prepareState(tx, id, interruptRequest))
    if (ended(state.run)) return state
    if (!state.input) {
      const captured = state
      let built: Awaited<ReturnType<RunDependencies['buildInput']>> | undefined
      try {
        built = await deps.buildInput(structuredClone(state.task), structuredClone(state.run))
      } catch (error) {
        // T4/Host may reject because control changed while building. Recheck
        // under the competing lock; another worker may also have saved input.
        state = await repos.withTx((tx) => prepareState(tx, id, interruptRequest))
        if (ended(state.run)) return state
        if (!state.input) throw error
      }
      if (built) {
        const value = built
        await repos.withTx(async (tx) => {
          const current = await prepareState(tx, id, interruptRequest)
          const { task, run } = current
          if (ended(run) || current.input) return
          if (task.version !== captured.task.version)
            fail('version_conflict', 'Task changed during input preparation')
          const { inputIds = [], ...wire } = value
          const input = E.PrepareExecutionInputSchema.parse({
            ...wire,
            dispatch_key: run.dispatch_key,
            workspace_id: await workspace(tx, task, run),
            owner: owner(task),
            caller: { actor_id: task.owner_id, service_id: 'teamwork' },
          })
          if (!(await record(tx, run, 'prepare', input)))
            fail('version_conflict', 'Prepare input changed')
          if (
            run.kind === 'coordinator' &&
            inputIds.length &&
            !(await record(tx, run, 'prepare-inputs', { ids: inputIds }))
          )
            fail('version_conflict', 'Prepared input set changed')
        })
      }
      state = await snapshot(id)
    }
    if (ended(state.run)) return state
    if (!state.input) fail('invalid_transition', 'Missing durable prepare input')
    if (!state.run.execution_id) {
      const fact = await execution.prepare(state.input)
      await ingest(id, fact)
      state = await snapshot(id)
    }
    return state
  }
  async function refresh(id: string) {
    const state = await snapshot(id)
    if (!state.run.execution_id || ended(state.run)) return state
    const fact = await execution.get({
      execution_id: state.run.execution_id,
      owner: owner(state.task),
    })
    if (fact) await ingest(id, fact)
    // null is not a not-sent proof; never clear the claim or dispatch-attempt receipt.
    if (!fact || (fact.status === 'queued' && fact.send_state === 'not_sent')) {
      await repos.withTx(async (tx) => {
        const { task, run } = await locked(tx, id)
        if (ended(run) || !(await repos.getCommand(tx, scope(id), 'dispatch'))) return
        if (!(await record(tx, run, 'dispatch-uncertain', { execution_id: run.execution_id })))
          return
        if (
          !stopped(task, run) &&
          (!task.blocked_reason || task.blocked_reason.code === 'execution_unknown')
        )
          await saveTask(tx, task, {
            status: 'blocked',
            next_run_at: null,
            blocked_reason: {
              code: 'execution_unknown',
              message: 'Dispatch attempt has no confirmed result; observe or fence this execution',
              run_id: id,
              resource_id: null,
            },
          })
        await event(tx, run, 'dispatch-uncertain')
        await wake(tx, task, run, 'dispatch-uncertain')
      })
    }
    return snapshot(id)
  }
  function stopped(task: C.Task, run: C.Run) {
    return (
      closed(task) || task.control_intent !== 'none' || task.dispatch_epoch !== run.dispatch_epoch
    )
  }
  async function mustInterrupt(tx: C.Tx, task: C.Task, run: C.Run) {
    if (!stopped(task, run)) return false
    // Submission fences NEW sends. Only the selected, already running coordinator
    // may finish naturally; all evidence is read under the same Task lock.
    if (
      !['in_progress', 'blocked'].includes(task.status) ||
      task.control_intent !== 'submit_review' ||
      task.dispatch_epoch !== run.dispatch_epoch + 1 ||
      task.result_run_id !== run.id ||
      run.kind !== 'coordinator' ||
      run.work_item_id !== null ||
      run.result?.run_id !== run.id ||
      !['running', 'waiting_input', 'unknown'].includes(run.status) ||
      !run.started_at ||
      !run.execution_id ||
      !run.session_id ||
      run.pending_resolution
    )
      return true
    const receipt = await repos.getCommand(tx, scope(run.id), 'dispatch')
    const binding = await repos.getSession(tx, run.session_id)
    return !(
      receipt?.status === 'accepted' &&
      isDeepStrictEqual(receipt.response, { execution_id: run.execution_id }) &&
      binding?.current_run_id === run.id &&
      binding.task_id === task.id &&
      binding.workspace_id === task.coordinator_id &&
      binding.role === 'coordinator' &&
      binding.work_item_id === null &&
      !(await history(tx, run)).some((other) => other.id !== run.id && other.attempt >= run.attempt)
    )
  }
  async function interrupt(id: string, requestId: string) {
    const state = await prepare(id, requestId)
    if (ended(state.run)) {
      await repos.withTx((tx) => applyOutcome(tx, id))
      return
    }
    if (!state.run.execution_id || !state.input)
      fail('invalid_transition', 'Missing prepared identity')
    const result = await execution.interrupt({
      execution_id: state.run.execution_id,
      owner: owner(state.task),
      dispatch_key: state.run.dispatch_key,
      expected_runtime_instance_id: state.input.expected_runtime_instance_id,
      request_id: requestId,
      reason: 'Teamwork control intent',
    })
    if (result.outcome === 'execution_mismatch')
      fail('invalid_transition', 'Interrupt execution mismatch')
    // delivered is not a local terminal state. Only the returned fact is projected.
    await ingest(id, result.execution)
  }
  async function dispatch(id: string) {
    const state = await prepare(id)
    if (ended(state.run)) {
      await repos.withTx((tx) => applyOutcome(tx, id))
      return
    }
    const admission = await repos.withTx(async (tx) => {
      const settings = await repos.getSettings(tx, true)
      const { task, run } = await locked(tx, id)
      if (ended(run)) return 'done' as const
      if (stopped(task, run))
        return (await mustInterrupt(tx, task, run)) ? ('stop' as const) : ('observe' as const)
      if (await repos.getCommand(tx, scope(id), 'dispatch')) return 'observe' as const
      if (
        settings.lifecycle === 'disabled' ||
        !(await deps.lifecycle.canContinue(tx, task)).allowed
      )
        return 'stop' as const
      if (
        !['ready', 'in_progress'].includes(task.status) ||
        task.blocked_reason ||
        run.status !== 'queued' ||
        !(await latest(tx, run))
      )
        return 'observe' as const
      const resources = await repos.resources(tx, task.id)
      // A verified member mount is intentionally read-only during summary.
      // It cannot authorize a writer on that same workspace.
      const target = await workspace(tx, task, run)
      if (
        resources.some(
          (r) =>
            !r.replaced_by &&
            r.state !== 'orphan' &&
            r.state !== 'ready' &&
            !(
              r.type === 'mount' &&
              r.workspace_id &&
              r.workspace_id !== target &&
              r.state === 'sealed' &&
              r.operation === 'seal' &&
              r.observed_mode === 'read_only' &&
              r.external_id &&
              r.op_id
            ),
        )
      )
        return 'observe' as const
      if (!run.execution_id || !run.session_id || run.execution_id !== state.run.execution_id)
        fail('invalid_transition', 'Prepared binding changed')
      // Commit this at-most-once sending decision BEFORE network I/O. A crash here
      // intentionally leaves a reserved claim requiring observation/fencing, not a replay.
      if (!(await record(tx, run, 'dispatch', { execution_id: run.execution_id })))
        return 'observe' as const
      return 'send' as const
    })
    if (admission === 'done') return
    if (admission === 'stop') {
      await interrupt(id, `control:${id}:${state.task.dispatch_epoch}`)
      return
    }
    if (admission === 'observe') {
      const current = await refresh(id)
      if (!ended(current.run) && current.mustInterrupt)
        await interrupt(id, `control:${id}:${current.task.dispatch_epoch}`)
      return
    }
    // Recheck after committing the admission marker. Core fence covers the last
    // check-to-send race; the post-call check targets the same execution.
    const before = await snapshot(id)
    if (ended(before.run)) {
      await repos.withTx((tx) => applyOutcome(tx, id))
      return
    }
    if (stopped(before.task, before.run)) {
      await interrupt(id, `control:${id}:${before.task.dispatch_epoch}`)
      return
    }
    if (!before.input || !before.run.execution_id)
      fail('invalid_transition', 'Prepared input missing')
    try {
      await ingest(
        id,
        await execution.dispatch({ ...before.input, execution_id: before.run.execution_id }),
      )
    } catch (error) {
      await refresh(id)
      const after = await snapshot(id)
      if (!ended(after.run) && after.mustInterrupt)
        await interrupt(id, `control:${id}:${after.task.dispatch_epoch}`)
      throw error
    }
    const after = await snapshot(id)
    if (!ended(after.run) && after.mustInterrupt)
      await interrupt(id, `control:${id}:${after.task.dispatch_epoch}`)
  }
  async function resolve(id: string) {
    const state = await snapshot(id)
    const pending = state.run.pending_resolution
    if (!pending || ended(state.run)) {
      await repos.withTx((tx) => applyOutcome(tx, id))
      return
    }
    if (!state.run.execution_id || state.run.status !== 'unknown')
      fail('invalid_transition', 'Execution is not resolvable')
    // Timestamp/evidence come from T1's persistent request, never the retry clock.
    const fact = await execution.resolve({
      execution_id: state.run.execution_id,
      owner: owner(state.task),
      expected_seq: state.run.applied_exec_seq,
      resolution: {
        request_id: pending.request_id,
        actor_id: pending.evidence.actor.id,
        outcome: pending.outcome,
        evidence: JSON.stringify(pending.evidence),
        resolved_at: pending.evidence.recorded_at,
      },
    })
    await repos.withTx(async (tx) => {
      const current = await locked(tx, id)
      if (!ended(current.run) && current.run.pending_resolution?.request_id !== pending.request_id)
        fail('version_conflict', 'Resolution intent changed')
      await project(tx, id, fact)
      await applyOutcome(tx, id)
    })
  }
  return { claim, project, applyOutcome, dispatch, interrupt, resolve }
}
