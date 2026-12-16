import { createHash, randomUUID } from 'node:crypto'
import * as C from '../contracts/index.js'
import { type Principal, authorize, checkVersion, fail, ownedTask } from './authz.js'
import type { Clock, ExecutionPort, QueuePort, Repos } from './ports.js'
import type { TaskStateMachine } from './state-machine.js'

// Key order is not part of command identity; arrays remain ordered.
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (value && typeof value === 'object')
    return `{${Object.entries(value)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`)
      .join(',')}}`
  return JSON.stringify(value)
}
export interface CommandDependencies {
  repos: Repos
  queue: QueuePort
  clock: Clock
  machine: TaskStateMachine
  execution: ExecutionPort
  /** Host checks that the coordinator workspace belongs to this owner scope. */
  authorizeWorkspace(principal: Principal, workspaceId: string, tx?: C.Tx): Promise<boolean>
}
export function createCommands(deps: CommandDependencies) {
  const { repos, clock, queue, machine } = deps
  async function workspace(principal: Principal, id: string) {
    authorize(principal)
    if (!(await deps.authorizeWorkspace(principal, id))) fail('not_found', 'Workspace not found')
  }
  async function claim(
    tx: C.Tx,
    principal: Principal,
    scope: string,
    requestId: string,
    payload: unknown,
  ) {
    const record: C.CommandRecord = {
      scope_key: scope,
      request_id: requestId,
      payload_hash: createHash('sha256').update(canonical(payload)).digest('hex'),
      actor: principal.actor,
      status: 'pending',
      response: null,
      created_at: clock.now().toISOString(),
      completed_at: null,
    }
    if (await repos.claimCommand(tx, record)) return record
    const old = await repos.getCommand(tx, scope, requestId)
    if (
      !old ||
      old.payload_hash !== record.payload_hash ||
      canonical(old.actor) !== canonical(record.actor)
    )
      fail('idempotency_conflict', 'Request identity has a different payload or actor')
    return old
  }
  async function finish(tx: C.Tx, record: C.CommandRecord, response: unknown) {
    await repos.saveCommand(tx, {
      ...record,
      status: 'accepted',
      response: JSON.parse(JSON.stringify(response)),
      completed_at: clock.now().toISOString(),
    })
  }
  async function detail(tx: C.Tx, principal: Principal, id: string) {
    await ownedTask(repos, tx, principal, id, false)
    const result = await repos.getDetail(tx, principal.ownerId, id)
    if (!result) fail('not_found', 'Task not found')
    result.allowed_commands = await machine.allowedCommands(tx, result.task, principal.actor)
    return result
  }
  async function create(principal: Principal, value: C.CreateTaskInput) {
    authorize(principal)
    const input = C.CreateTaskInputSchema.parse(value)
    await workspace(principal, input.coordinator_id)
    return repos.withTx(async (tx) => {
      const record = await claim(
        tx,
        principal,
        `create:${principal.ownerId}`,
        input.request_id,
        input,
      )
      if (record.response) return C.TaskDetailSchema.parse(record.response)
      const now = clock.now().toISOString()
      const { request_id: _request, ...draft } = input
      const task = C.TaskSchema.parse({
        ...draft,
        id: randomUUID(),
        owner_id: principal.ownerId,
        status: 'backlog',
        version: 0,
        control_intent: 'none',
        dispatch_epoch: 0,
        blocked_reason: null,
        workflow_snapshot: null,
        result_run_id: null,
        next_run_at: null,
        resources: { total: 0, ready: 0, uncertain: 0, failed: 0, readonly: 0 },
        created_at: now,
        updated_at: now,
        started_at: null,
        ended_at: null,
      })
      await repos.insertTask(tx, task)
      await repos.appendEvent(tx, {
        task_id: task.id,
        kind: 'task_created',
        actor: principal.actor,
        payload: { version: 0 },
        dedupe_key: `create:${task.id}`,
        created_at: now,
      })
      const response = await detail(tx, principal, task.id)
      await finish(tx, record, response)
      return response
    })
  }
  async function commands(principal: Principal, taskId: string, value: C.TaskCommand) {
    authorize(principal)
    const command = C.TaskCommandSchema.parse(value)
    // Check existing task ownership before any workspace lookup or replay.
    const task = await repos.withTx((tx) => ownedTask(repos, tx, principal, taskId, false))
    if (command.command === 'update_draft') await workspace(principal, command.draft.coordinator_id)
    if (command.command === 'accept') {
      const preparation = await repos.withTx(async (tx) => {
        const locked = await ownedTask(repos, tx, principal, taskId)
        const record = await claim(tx, principal, `task:${taskId}`, command.request_id, command)
        if (record.response) return { response: C.CommandResponseSchema.parse(record.response) }
        return { snapshot: await machine.reviewSnapshot(tx, locked, command) }
      })
      if (preparation.response) return preparation.response
      const receipt = await machine.verifyReview(preparation.snapshot, principal.actor)
      return repos.withTx(async (tx) => {
        const locked = await ownedTask(repos, tx, principal, taskId)
        const record = await claim(tx, principal, `task:${taskId}`, command.request_id, command)
        if (record.response) return C.CommandResponseSchema.parse(record.response)
        const response = await machine.apply(tx, locked, command, principal.actor, receipt)
        await finish(tx, record, response)
        return response
      })
    }
    return repos.withTx(async (tx) => {
      if (['start', 'resume', 'retry'].includes(command.command)) await repos.getSettings(tx, true)
      const locked = await ownedTask(repos, tx, principal, taskId)
      if (
        command.command === 'start' &&
        !(await deps.authorizeWorkspace(principal, locked.coordinator_id, tx))
      )
        fail('not_found', 'Coordinator workspace unavailable')
      const record = await claim(tx, principal, `task:${taskId}`, command.request_id, command)
      if (record.response) return C.CommandResponseSchema.parse(record.response)
      // Start holds the same Settings row as T6 drain. No Runtime/AFS call here.
      if (command.command === 'start' && locked.coordinator_id !== task.coordinator_id)
        fail('version_conflict', 'Coordinator changed during authorization')
      const response = await machine.apply(tx, locked, command, principal.actor)
      await finish(tx, record, response)
      return response
    })
  }
  async function inputs(principal: Principal, taskId: string, value: C.InputRequest) {
    authorize(principal)
    const input = C.InputRequestSchema.parse(value)
    return repos.withTx(async (tx) => {
      const task = await ownedTask(repos, tx, principal, taskId)
      const record = await claim(tx, principal, `task:${taskId}`, input.request_id, {
        operation: 'input',
        ...input,
      })
      if (record.response) return C.CommandResponseSchema.parse(record.response)
      checkVersion(task, input.expected_version)
      if (
        ['done', 'cancelled', 'in_review'].includes(task.status) ||
        task.control_intent === 'cancel' ||
        task.control_intent === 'submit_review'
      )
        fail('invalid_transition', 'Task does not accept input')
      const now = clock.now().toISOString()
      await repos.insertInput(tx, {
        id: randomUUID(),
        task_id: task.id,
        actor_id: principal.actor.id,
        request_id: input.request_id,
        text: input.text,
        created_at: now,
        consumed_by_run_id: null,
      })
      if (
        !(await repos.saveTask(
          tx,
          { ...task, version: task.version + 1, updated_at: now },
          task.version,
        ))
      )
        fail('version_conflict', 'Task changed')
      await repos.appendEvent(tx, {
        task_id: task.id,
        kind: 'input_added',
        actor: principal.actor,
        payload: { request_id: input.request_id },
        dedupe_key: JSON.stringify(['input', task.id, input.request_id]),
        created_at: now,
      })
      await queue.enqueue(tx, {
        task_id: task.id,
        owner_id: task.owner_id,
        reason: 'input',
        dedupe_key: JSON.stringify(['input', task.id, input.request_id]),
        not_before: null,
      })
      const response: C.CommandResponse = {
        request_id: input.request_id,
        status: 'accepted',
        task_id: task.id,
        version: task.version + 1,
      }
      await finish(tx, record, response)
      return response
    })
  }
  async function respond(
    principal: Principal,
    taskId: string,
    questionId: string,
    value: C.RespondRequest,
  ) {
    authorize(principal)
    const input = C.RespondRequestSchema.parse(value)
    const scope = `task:${taskId}`
    const payload = { operation: 'respond', questionId, ...input }
    async function validate(tx: C.Tx, task: C.Task, reserved?: C.Run) {
      if (!reserved) checkVersion(task, input.expected_version)
      const run = await repos.getRun(tx, input.run_id)
      const session = await repos.getSession(tx, input.session_id)
      if (
        !run ||
        run.task_id !== task.id ||
        (!reserved && run.status !== 'waiting_input') ||
        !run.execution_id ||
        (reserved && reserved.execution_id !== run.execution_id) ||
        run.session_id !== input.session_id ||
        run.dispatch_epoch !== task.dispatch_epoch ||
        !session ||
        session.task_id !== task.id ||
        session.current_run_id !== run.id ||
        session.work_item_id !== run.work_item_id ||
        task.control_intent !== 'none' ||
        ['done', 'cancelled'].includes(task.status)
      )
        fail('invalid_transition', 'Question is not attached to the current waiting turn')
      return run
    }
    const prepared = await repos.withTx(async (tx) => {
      const task = await ownedTask(repos, tx, principal, taskId)
      const record = await claim(tx, principal, scope, input.request_id, payload)
      if (record.status === 'accepted')
        return { response: C.CommandResponseSchema.parse(record.response) }
      const reserved = record.response ? C.RunSchema.parse(record.response) : undefined
      const run = await validate(tx, task, reserved)
      if (!reserved)
        await repos.saveCommand(tx, { ...record, response: JSON.parse(JSON.stringify(run)) })
      return { run, task }
    })
    if (prepared.response) return prepared.response
    // Core owns request-to-execution validation and response_id deduplication.
    // Pending durable commands retry the same identity after a lost ACK.
    const fact = await deps.execution.respond({
      execution_id: prepared.run.execution_id!,
      owner: { owner_id: principal.ownerId, owner_ref: taskId },
      session_id: input.session_id,
      request_id: questionId,
      response_id: input.request_id,
      answer: canonical(input.answers),
    })
    if (
      fact.id !== prepared.run.execution_id ||
      fact.session_id !== input.session_id ||
      fact.dispatch_key !== prepared.run.dispatch_key ||
      fact.owner.owner_id !== principal.ownerId ||
      fact.owner.owner_ref !== taskId
    )
      fail('invalid_transition', 'Execution response identity mismatch')
    return repos.withTx(async (tx) => {
      const task = await ownedTask(repos, tx, principal, taskId)
      const record = await claim(tx, principal, scope, input.request_id, payload)
      if (record.status === 'accepted') return C.CommandResponseSchema.parse(record.response)
      // Core may already have advanced the same run. Never project it here.
      const session = await repos.getSession(tx, input.session_id)
      if (
        session?.current_run_id !== input.run_id ||
        session.task_id !== task.id ||
        task.dispatch_epoch !== prepared.task.dispatch_epoch ||
        task.control_intent !== 'none'
      )
        fail('version_conflict', 'Turn changed during response')
      const now = clock.now().toISOString()
      if (
        !(await repos.saveTask(
          tx,
          { ...task, version: task.version + 1, updated_at: now },
          task.version,
        ))
      )
        fail('version_conflict', 'Task changed')
      await repos.appendEvent(tx, {
        task_id: task.id,
        kind: 'input_added',
        actor: principal.actor,
        payload: {
          question_request_id: questionId,
          response_id: input.request_id,
          run_id: input.run_id,
          session_id: input.session_id,
        },
        dedupe_key: JSON.stringify(['respond', task.id, input.request_id]),
        created_at: now,
      })
      const response: C.CommandResponse = {
        request_id: input.request_id,
        status: 'applied',
        task_id: task.id,
        version: task.version + 1,
      }
      await finish(tx, record, response)
      return response
    })
  }
  return {
    create,
    commands,
    inputs,
    respond,
    get: (principal: Principal, id: string) => repos.withTx((tx) => detail(tx, principal, id)),
    async list(principal: Principal, value: C.BoardQuery) {
      authorize(principal)
      const query = C.BoardQuerySchema.parse(value)
      return repos.withTx(async (tx) => {
        const board = await repos.listTasks(tx, principal.ownerId, query)
        for (const column of Object.values(board.columns))
          for (const summary of column.items)
            summary.allowed_commands = await machine.allowedCommands(
              tx,
              summary.task,
              principal.actor,
            )
        return board
      })
    },
    async page(
      principal: Principal,
      id: string,
      kind: 'workItems' | 'runs' | 'sessions' | 'artifacts' | 'events',
      value: C.PageQuery,
    ): Promise<
      | C.Page<C.WorkItem>
      | C.Page<C.Run>
      | C.Page<C.SessionBinding>
      | C.Page<C.Artifact>
      | C.Page<C.Event>
    > {
      const query = C.PageQuerySchema.parse(value)
      return repos.withTx(async (tx) => {
        await ownedTask(repos, tx, principal, id, false)
        return repos[kind](tx, id, query)
      })
    },
  }
}
export type Commands = ReturnType<typeof createCommands>
