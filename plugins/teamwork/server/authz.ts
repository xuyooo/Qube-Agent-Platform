import type { Actor, ApiError, Task, Tx } from '../contracts/index.js'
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
