import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import * as C from '../contracts/index.js'
import { createAgentCommands } from './agent-commands.js'
import { authorize, checkVersion, fail } from './authz.js'
import type {
  Clock,
  LifecycleGuard,
  QueuePort,
  Repos,
  ResourceManager,
  RunLifecycle,
  StateMachine,
} from './ports.js'

export interface StateDependencies {
  repos: Repos
  queue: QueuePort
  clock: Clock
  lifecycle: LifecycleGuard
  runs: RunLifecycle
  resources: ResourceManager
  workflow: NonNullable<C.Task['workflow_snapshot']>
}
const terminal = (task: C.Task) => task.status === 'done' || task.status === 'cancelled'
const currentResources = (resources: C.Resource[]) =>
  resources
    .filter((r) => !r.replaced_by && r.state !== 'orphan')
    .sort((a, b) => a.id.localeCompare(b.id))
const unsettledResource = (r: C.Resource) =>
  ['uncertain', 'resolved', 'mutating', 'creating', 'releasing'].includes(r.state)
export async function allPages<T>(read: (query: C.PageQuery) => Promise<C.Page<T>>): Promise<T[]> {
  const items: T[] = []
  let cursor: string | undefined
  do {
    const page = await read({ limit: 100, cursor })
    items.push(...page.items)
    cursor = page.next_cursor ?? undefined
  } while (cursor)
  return items
}
interface ReviewSnapshot {
  task: C.Task
  submission: C.Submission
  resources: C.Resource[]
}
/** A receipt is issued only by the trusted verifier, and consumed once on write. */
export interface ReviewReceipt {
  readonly verified: true
}

export function createStateMachine(deps: StateDependencies) {
  const { repos, clock, queue } = deps
  const receipts = new WeakMap<
    ReviewReceipt,
    { snapshot: ReviewSnapshot; verifiedResources: C.Resource[]; valid: boolean }
  >()
  async function allowedCommands(tx: C.Tx, task: C.Task, actor: C.Actor): Promise<C.CommandName[]> {
    authorize({ actor, ownerId: task.owner_id })
    return eligibleCommands(tx, task)
  }
  async function eligibleCommands(tx: C.Tx, task: C.Task): Promise<C.CommandName[]> {
    if (terminal(task)) return []
    const allowed: C.CommandName[] = ['set_priority', 'cancel']
    const active = await repos.activeRuns(tx, task.id)
    const resources = currentResources(await repos.resources(tx, task.id))
    const unsafe = active.some((r) => r.status === 'unknown') || resources.some(unsettledResource)
    if (active.some((r) => r.status === 'unknown' && !r.pending_resolution))
      allowed.push('resolve_execution')
    if (resources.some((r) => r.state === 'uncertain')) allowed.push('resolve_resource')
    if (task.control_intent === 'cancel')
      return allowed.filter((c) => c === 'set_priority' || c.startsWith('resolve_'))
    if (task.status === 'backlog' && task.control_intent === 'none') {
      allowed.push('update_draft')
      if ((await repos.getSettings(tx, false)).lifecycle === 'active') allowed.push('start')
      return allowed
    }
    if (task.control_intent === 'none' && ['ready', 'in_progress', 'blocked'].includes(task.status))
      allowed.push('pause')
    if (
      task.status === 'blocked' &&
      task.blocked_reason?.code === 'paused' &&
      !unsafe &&
      !active.length &&
      task.control_intent === 'pause'
    )
      allowed.push('resume')
    if (
      task.status === 'blocked' &&
      task.control_intent === 'none' &&
      !unsafe &&
      !active.length &&
      task.blocked_reason?.code === 'execution_failed'
    )
      allowed.push('retry')
    if (
      ['in_progress', 'blocked'].includes(task.status) &&
      task.control_intent === 'none' &&
      !unsafe
    )
      allowed.push('submit_review')
    if (task.status === 'in_review' && task.control_intent === 'none' && !unsafe && !active.length)
      allowed.push('accept', 'rework')
    return allowed
  }
  async function reviewSnapshot(
    tx: C.Tx,
    task: C.Task,
    command: Extract<C.TaskCommand, { command: 'accept' }>,
    requireSealed = true,
  ): Promise<ReviewSnapshot> {
    checkVersion(task, command.expected_version)
    if (
      task.status !== 'in_review' ||
      task.control_intent !== 'none' ||
      task.result_run_id !== command.result_run_id
    )
      fail('invalid_transition', 'Submission is no longer current')
    if ((await repos.activeRuns(tx, task.id)).length)
      fail('invalid_transition', 'Execution has not stopped')
    const run = await repos.getRun(tx, command.result_run_id)
    if (
      !run ||
      run.task_id !== task.id ||
      run.work_item_id !== null ||
      run.status !== 'succeeded' ||
      !run.result ||
      run.result.run_id !== run.id ||
      run.result.digest !== command.submission_digest
    )
      fail('invalid_transition', 'Submission identity or digest mismatch')
    const items = await allPages((query) => repos.workItems(tx, task.id, query))
    if (items.some((i) => i.required && i.status !== 'done'))
      fail('invalid_transition', 'Required work is not accepted')
    const resources = currentResources(await repos.resources(tx, task.id))
    if (
      requireSealed &&
      (!resources.some((r) => r.workspace_id === task.coordinator_id) ||
        resources.some((r) =>
          r.workspace_id === task.coordinator_id
            ? r.state !== 'sealed' || r.observed_mode !== 'read_only'
            : r.state !== 'released',
        ))
    )
      fail('invalid_transition', 'Resources are not sealed')
    return { task: structuredClone(task), submission: run.result, resources }
  }
  async function verifyReview(snapshot: ReviewSnapshot, actor: C.Actor): Promise<ReviewReceipt> {
    // ResourceManager.verify must re-probe trusted bindings AND recompute the
    // supplied submission digest; ready is its positive verification contract.
    const outcome = await deps.resources.verify({
      task_id: snapshot.task.id,
      submission: snapshot.submission,
      actor,
    })
    const observed = currentResources(outcome.resources)
    const coordinator = snapshot.resources.filter(
      (r) => r.workspace_id === snapshot.task.coordinator_id,
    )
    const members = snapshot.resources.filter(
      (r) => r.workspace_id !== snapshot.task.coordinator_id,
    )
    const valid =
      outcome.state === 'ready' &&
      observed.length === coordinator.length &&
      members.every((r) => r.state === 'released') &&
      coordinator.every((r) =>
        observed.some(
          (o) =>
            o.id === r.id &&
            o.task_id === r.task_id &&
            o.op_id === r.op_id &&
            o.external_id === r.external_id &&
            o.workspace_id === r.workspace_id &&
            o.state === 'sealed' &&
            o.observed_mode === 'read_only',
        ),
      )
    const receipt: ReviewReceipt = { verified: true }
    const verifiedResources = snapshot.resources.map(
      (row) => observed.find((value) => value.id === row.id) ?? row,
    )
    receipts.set(receipt, structuredClone({ snapshot, verifiedResources, valid }))
    return receipt
  }
  async function apply(
    tx: C.Tx,
    original: C.Task,
    command: C.TaskCommand,
    actor: C.Actor,
    receipt?: ReviewReceipt,
  ): Promise<C.CommandResponse> {
    authorize({ actor, ownerId: original.owner_id })
    return transition(tx, original, command, actor, receipt)
  }
  // Never exported: only the owner wrapper or fully validating agent transaction calls this.
  async function transition(
    tx: C.Tx,
    original: C.Task,
    command: C.TaskCommand,
    actor: C.Actor,
    receipt?: ReviewReceipt,
  ): Promise<C.CommandResponse> {
    checkVersion(original, command.expected_version)
    if (
      command.command !== 'accept' &&
      !(await eligibleCommands(tx, original)).includes(command.command)
    )
      fail('invalid_transition', 'Command is not allowed in this state')
    const task = structuredClone(original)
    const now = clock.now().toISOString()
    const asyncCommand = !['update_draft', 'set_priority', 'accept'].includes(command.command)
    const blocked = (code: NonNullable<C.Task['blocked_reason']>['code'], message: string) => {
      task.status = 'blocked'
      task.blocked_reason = { code, message, run_id: null, resource_id: null }
    }
    switch (command.command) {
      case 'update_draft':
        Object.assign(task, command.draft)
        break
      case 'set_priority':
        task.priority = command.priority
        break
      case 'start': {
        const settings = await repos.getSettings(tx, true)
        if (settings.protocol_major !== 1) fail('protocol_mismatch', 'Unsupported protocol')
        if (settings.lifecycle !== 'active') fail('invalid_transition', 'Plugin is not active')
        const guard = await deps.lifecycle.canStart(tx, actor)
        if (!guard.allowed)
          fail(
            guard.reason === 'unauthorized'
              ? 'not_found'
              : guard.reason === 'protocol_mismatch'
                ? 'protocol_mismatch'
                : 'invalid_transition',
            'Start denied',
          )
        task.workflow_snapshot = C.WorkflowSnapshotSchema.parse(deps.workflow)
        task.status = 'ready'
        task.started_at = now
        break
      }
      case 'pause':
      case 'cancel':
        task.control_intent = command.command
        task.dispatch_epoch++
        task.next_run_at = null
        // Reconcile confirms stopped executions/resources before final states.
        break
      case 'resume': {
        const guard = await deps.lifecycle.canContinue(tx, task)
        if (!guard.allowed) fail('invalid_transition', 'Continuation denied')
        task.control_intent = 'none'
        task.status = 'ready'
        task.blocked_reason = null
        break
      }
      case 'retry': {
        const run = await repos.getRun(tx, command.run_id)
        if (
          !run ||
          run.task_id !== task.id ||
          run.work_item_id !== null ||
          !['failed', 'interrupted'].includes(run.status) ||
          !run.failure?.safe_to_retry ||
          run.pending_resolution ||
          !run.outcome_applied_at
        )
          fail('invalid_transition', 'Run is not safely retryable')
        const history = await allPages((query) => repos.runs(tx, task.id, query))
        if (history.some((r) => r.work_item_id === null && r.attempt > run.attempt))
          fail('invalid_transition', 'Run has already been superseded')
        const guard = await deps.lifecycle.canContinue(tx, task)
        if (!guard.allowed) fail('invalid_transition', 'Continuation denied')
        task.dispatch_epoch++
        const next = C.RunSchema.parse({
          ...run,
          id: randomUUID(),
          dispatch_key: randomUUID(),
          dispatch_epoch: task.dispatch_epoch,
          attempt: run.attempt + 1,
          execution_id: null,
          session_id: null,
          status: 'queued',
          applied_exec_seq: 0,
          result: null,
          pending_resolution: null,
          outcome_applied_at: null,
          failure: null,
          next_retry_at: null,
          created_at: now,
          started_at: null,
          ended_at: null,
          last_event_at: null,
        })
        if (!(await deps.runs.claim(tx, next))) fail('invalid_transition', 'Run slot is occupied')
        task.status = 'ready'
        task.blocked_reason = null
        task.next_run_at = null
        break
      }
      case 'submit_review': {
        const run = await repos.getRun(tx, command.submission.run_id)
        if (
          !run ||
          run.task_id !== task.id ||
          run.work_item_id !== null ||
          run.kind !== 'coordinator' ||
          !['running', 'waiting_input', 'succeeded'].includes(run.status) ||
          run.dispatch_epoch !== task.dispatch_epoch
        )
          fail('invalid_transition', 'Submission run is not current')
        const history = await allPages((query) => repos.runs(tx, task.id, query))
        if (history.some((r) => r.work_item_id === null && r.attempt > run.attempt))
          fail('invalid_transition', 'Stale submission')
        const items = await allPages((query) => repos.workItems(tx, task.id, query))
        if (items.some((i) => i.required && i.status !== 'done'))
          fail('invalid_transition', 'Required work is not accepted')
        const artifacts = await allPages((query) => repos.artifacts(tx, task.id, query))
        if (
          command.submission.artifact_ids.some(
            (id) => !artifacts.some((a) => a.id === id && a.run_id === run.id),
          )
        )
          fail('invalid_transition', 'Artifact does not belong to submission run')
        if (
          task.acceptance.some(
            (criterion) =>
              !command.submission.criteria_evidence.some((e) => e.criterion === criterion),
          )
        )
          fail('invalid_transition', 'Acceptance evidence is incomplete')
        if (run.result && !isDeepStrictEqual(run.result, command.submission))
          fail('invalid_transition', 'Run already has a submission')
        if (
          !(await repos.saveRun(tx, { ...run, result: command.submission }, run.applied_exec_seq))
        )
          fail('version_conflict', 'Run changed')
        task.result_run_id = run.id
        task.control_intent = 'submit_review'
        task.dispatch_epoch++
        task.next_run_at = null
        break
      }
      case 'accept': {
        const verification = receipt && receipts.get(receipt)
        if (!receipt || !verification)
          fail('invalid_transition', 'Trusted review verification is required')
        receipts.delete(receipt)
        const current = await reviewSnapshot(tx, task, command, false)
        if (
          !isDeepStrictEqual(current.task, verification.snapshot.task) ||
          !isDeepStrictEqual(current.submission, verification.snapshot.submission)
        )
          fail('version_conflict', 'Review changed during verification')
        if (!verification.valid) {
          blocked('review_failed', 'Resource or digest verification failed')
          break
        }
        if (!isDeepStrictEqual(current.resources, verification.verifiedResources))
          fail('version_conflict', 'Resources changed after verification')
        // CAS also holds each resource row until commit. A concurrent T3 write
        // between the read above and this write cannot slip past verification.
        for (const resource of current.resources) {
          if (
            !(await repos.saveResource(
              tx,
              { ...resource, version: resource.version + 1, updated_at: now },
              resource.op_id,
              resource.version,
            ))
          )
            fail('version_conflict', 'Resource changed during acceptance')
        }
        task.status = 'done'
        task.ended_at = now
        task.blocked_reason = null
        break
      }
      case 'rework': {
        const previousRunId = task.result_run_id
        if (!previousRunId) fail('invalid_transition', 'No submission to return for rework')
        await repos.insertInput(tx, {
          id: randomUUID(),
          task_id: task.id,
          actor_id: actor.id,
          request_id: command.request_id,
          text: `Final review returned for rework (run ${previousRunId}): ${command.reason}`,
          created_at: now,
          consumed_by_run_id: null,
        })
        task.dispatch_epoch++
        task.control_intent = 'none'
        task.result_run_id = null
        task.next_run_at = null
        blocked('waiting_resource', 'Rework requires confirmed resource restoration')
        break
      }
      case 'resolve_execution': {
        const run = await repos.getRun(tx, command.run_id)
        if (!run || run.task_id !== task.id || run.status !== 'unknown' || run.pending_resolution)
          fail('invalid_transition', 'Execution is not awaiting resolution')
        const evidence = { ...command.evidence, actor, recorded_at: now }
        if (
          !(await repos.saveRun(
            tx,
            {
              ...run,
              pending_resolution: {
                request_id: command.request_id,
                outcome: command.outcome,
                evidence,
              },
            },
            run.applied_exec_seq,
          ))
        )
          fail('version_conflict', 'Run changed')
        break
      }
      case 'resolve_resource': {
        const resource = currentResources(await repos.resources(tx, task.id)).find(
          (r) => r.id === command.resource_id,
        )
        if (
          !resource ||
          resource.state !== 'uncertain' ||
          resource.op_id !== command.op_id ||
          command.evidence.references.length === 0
        )
          fail('invalid_transition', 'Matching operation and evidence references are required')
        if (
          !(await repos.saveResource(
            tx,
            {
              ...resource,
              version: resource.version + 1,
              state: 'resolved',
              evidence: { ...command.evidence, actor, recorded_at: now },
              updated_at: now,
            },
            command.op_id,
            resource.version,
          ))
        )
          fail('version_conflict', 'Resource changed')
        // resolved still blocks dispatch. T3 validates operation invalidation and probes.
        break
      }
    }
    task.version++
    task.updated_at = now
    if (!(await repos.saveTask(tx, task, original.version)))
      fail('version_conflict', 'Task changed')
    await repos.appendEvent(tx, {
      task_id: task.id,
      kind: command.command.startsWith('resolve_') ? 'resolution_recorded' : 'command_accepted',
      actor,
      payload: {
        command: JSON.parse(
          JSON.stringify(
            'evidence' in command
              ? { ...command, evidence: { ...command.evidence, actor, recorded_at: now } }
              : command,
          ),
        ),
        version: task.version,
      },
      dedupe_key: JSON.stringify(['command', task.id, command.request_id]),
      created_at: now,
    })
    if (asyncCommand || task.status === 'blocked')
      await queue.enqueue(tx, {
        task_id: task.id,
        owner_id: task.owner_id,
        reason: 'command',
        dedupe_key: JSON.stringify(['command', task.id, command.request_id]),
        not_before: null,
      })
    return {
      request_id: command.request_id,
      status: asyncCommand ? 'accepted' : 'applied',
      task_id: task.id,
      version: task.version,
    }
  }
  const agentCommands = createAgentCommands({ repos, queue, clock }, (tx, task, command, actor) =>
    transition(tx, task, command, actor),
  )
  return {
    apply,
    allowedCommands,
    reviewSnapshot,
    verifyReview,
    agentCommands,
  } satisfies StateMachine & Record<string, unknown>
}
export type TaskStateMachine = ReturnType<typeof createStateMachine>
