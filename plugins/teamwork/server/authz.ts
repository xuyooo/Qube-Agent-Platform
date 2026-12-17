import {
  type McpSessionContext,
  McpSessionContextSchema,
} from '../../../internal/types/plugin-extensions.js'
import type { Actor, ApiError, Task, Tx } from '../contracts/index.js'
import type { RunRef } from '../contracts/index.js'
import type { Repos } from './ports.js'

export class CommandError extends Error {
  constructor(readonly body: ApiError) {
    super(body.message)
  }
}
export function fail(code: ApiError['code'], message: string): never {
  const status =
    code === 'not_found'
      ? 404
      : code === 'invalid_input'
        ? 400
        : code === 'protocol_mismatch'
          ? 426
          : code === 'unavailable'
            ? 503
            : 409
  throw new CommandError({ status, code, message })
}

/** Both fields come from the host's authenticated scope, never request JSON. */
export interface Principal {
  actor: Actor
  ownerId: string
}
export function authorize(principal: Principal): void {
  if (
    !principal.ownerId ||
    !principal.actor.id ||
    (principal.actor.kind !== 'admin' &&
      (principal.actor.kind !== 'owner' || principal.actor.id !== principal.ownerId))
  ) {
    fail('not_found', 'Task not found')
  }
}
export async function ownedTask(
  repos: Repos,
  tx: Tx,
  principal: Principal,
  id: string,
  lock = true,
): Promise<Task> {
  authorize(principal)
  const task = await repos.getTask(tx, id, principal.ownerId, lock)
  if (!task) fail('not_found', 'Task not found')
  return task
}
export function checkVersion(task: Task, expected: number): void {
  if (task.version !== expected) fail('version_conflict', 'Task version changed')
}

/** Rechecks the Host-authenticated turn before any replay or business write. */
export async function agentTask(
  repos: Repos,
  tx: Tx,
  raw: McpSessionContext,
  ref: RunRef,
  role: 'coordinator' | 'member' | 'either' = 'coordinator',
) {
  const parsed = McpSessionContextSchema.safeParse(raw)
  if (!parsed.success) fail('not_found', 'Managed turn not found')
  const context = parsed.data
  if (
    context.ownership.turn_owner !== 'orchestrator' ||
    !context.execution_id ||
    context.principal.id !== context.ownership.owner.owner_id ||
    context.session_id !== ref.session_id ||
    context.ownership.owner.owner_ref !== ref.task_id
  )
    fail('not_found', 'Managed turn not found')
  const settings = await repos.getSettings(tx, true)
  const task = await repos.getTask(tx, ref.task_id, context.ownership.owner.owner_id, true)
  if (!task) fail('not_found', 'Managed turn not found')
  const run = await repos.getRun(tx, ref.run_id)
  const binding = await repos.getSession(tx, context.session_id)
  const item = run?.work_item_id ? await repos.getWorkItem(tx, run.work_item_id) : null
  if (
    !run ||
    !binding ||
    run.task_id !== task.id ||
    binding.task_id !== task.id ||
    binding.current_run_id !== run.id ||
    binding.workspace_id !== context.workspace_id ||
    (role !== 'either' && binding.role !== role) ||
    run.kind !== binding.role ||
    run.work_item_id !== binding.work_item_id ||
    (binding.role === 'coordinator'
      ? run.work_item_id !== null || context.workspace_id !== task.coordinator_id
      : !item ||
        item.task_id !== task.id ||
        item.assignee_id !== context.workspace_id ||
        item.status !== 'running') ||
    run.session_id !== context.session_id ||
    run.execution_id !== context.execution_id ||
    run.dispatch_epoch !== ref.dispatch_epoch
  )
    fail('not_found', 'Managed turn not found')
  let cursor: string | undefined
  do {
    const page = await repos.runs(tx, task.id, { limit: 100, cursor })
    if (
      page.items.some(
        (other) =>
          other.work_item_id === run.work_item_id &&
          other.id !== run.id &&
          other.attempt >= run.attempt,
      )
    )
      fail('not_found', 'Managed turn superseded')
    cursor = page.next_cursor ?? undefined
  } while (cursor)
  if (
    settings.lifecycle === 'disabled' ||
    !['running', 'waiting_input'].includes(run.status) ||
    !['in_progress', 'blocked'].includes(task.status) ||
    run.pending_resolution
  )
    fail('invalid_transition', 'Managed turn cannot write')
  const current = task.control_intent === 'none' && task.dispatch_epoch === ref.dispatch_epoch
  const submitted =
    run.kind === 'coordinator' &&
    task.control_intent === 'submit_review' &&
    task.result_run_id === run.id &&
    task.dispatch_epoch === ref.dispatch_epoch + 1
  if (!current && !submitted) fail('invalid_transition', 'Managed turn control changed')
  return { task, run, submitted, item, actor: { id: context.session_id, kind: 'agent' as const } }
}
