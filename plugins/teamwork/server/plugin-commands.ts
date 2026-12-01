import { createHash } from 'node:crypto'
import * as C from '../contracts/index.js'
import { CommandError, type Principal, authorize, fail } from './authz.js'
import { canonical } from './commands.js'
import type { LifecycleDependencies } from './lifecycle.js'
import type { Clock, LifecycleGuard, QueuePort } from './ports.js'
import { readSettings } from './protocol.js'

export function createPluginCommands(
  deps: LifecycleDependencies & {
    clock: Clock
    queue: QueuePort
    lifecycle: LifecycleGuard
  },
) {
  const { repos, clock, queue } = deps
  async function execute(principal: Principal, raw: C.PluginCommand) {
    authorize(principal)
    if (principal.actor.kind !== 'admin' || !(await deps.isAdministrator(principal.actor)))
      fail('not_found', 'Plugin not found')
    const input = C.PluginCommandSchema.parse(raw)
    const result = await repos.withTx<{ settings: C.PluginSettings } | { error: C.ApiError }>(
      async (tx) => {
        const settings = await readSettings(repos, tx, true)
        const record: C.CommandRecord = {
          scope_key: 'teamwork:plugin',
          request_id: input.request_id,
          payload_hash: createHash('sha256').update(canonical(input)).digest('hex'),
          actor: principal.actor,
          status: 'pending',
          response: null,
          created_at: clock.now().toISOString(),
          completed_at: null,
        }
        const claimed = await repos.claimCommand(tx, record)
        const command = claimed
          ? record
          : await repos.getCommand(tx, record.scope_key, record.request_id)
        if (
          !command ||
          command.payload_hash !== record.payload_hash ||
          canonical(command.actor) !== canonical(record.actor)
        )
          fail('idempotency_conflict', 'Request identity has a different payload or actor')
        if (command.status === 'accepted')
          return { settings: C.PluginSettingsSchema.parse(command.response) }
        if (command.status === 'rejected')
          return { error: C.ApiErrorSchema.parse(command.response) }
        try {
          const guard = await deps.lifecycle.canChange(tx, principal.actor, input)
          if (!guard.allowed)
            fail(
              guard.reason === 'unauthorized'
                ? 'not_found'
                : guard.reason === 'protocol_mismatch'
                  ? 'protocol_mismatch'
                  : 'invalid_transition',
              `Plugin change denied: ${guard.reason}`,
            )
        } catch (error) {
          if (!(error instanceof CommandError) || error.body.status === 503) throw error
          await repos.saveCommand(tx, {
            ...command,
            status: 'rejected',
            response: error.body,
            completed_at: clock.now().toISOString(),
          })
          return { error: error.body }
        }
        // Any failure from this point rolls back settings, audit and all wakes.
        const lifecycle =
          input.command === 'enable'
            ? 'active'
            : input.command === 'drain'
              ? 'draining'
              : 'disabled'
        const next = C.PluginSettingsSchema.parse({
          ...settings,
          lifecycle,
          version: settings.version + 1,
          actor: principal.actor,
          updated_at: clock.now().toISOString(),
        })
        if (!(await repos.saveSettings(tx, next, settings.version)))
          fail('version_conflict', 'Plugin settings version changed')
        // No plugin Event variant/task FK exists. The immutable command is the
        // lifecycle audit; do not invent a task or change task versions for this.
        // Wake all existing work atomically with enable/drain. Sweep remains the
        // recovery path; ordinary backlog is never implicitly started.
        if (lifecycle !== 'disabled') {
          let cursor: string | undefined
          do {
            const page = await repos.unsettledTasks(tx, { cursor, limit: 100 })
            for (const candidate of page.items) {
              const task = await repos.getTask(tx, candidate.id, candidate.owner_id, true)
              if (
                !task ||
                ['done', 'cancelled'].includes(task.status) ||
                (task.status === 'backlog' && task.control_intent !== 'cancel')
              )
                continue
              await queue.enqueue(tx, {
                task_id: task.id,
                owner_id: task.owner_id,
                reason: 'command',
                dedupe_key: `teamwork:plugin:${next.version}:${task.id}`,
                not_before: null,
              })
            }
            cursor = page.next_cursor ?? undefined
          } while (cursor)
        }
        await repos.saveCommand(tx, {
          ...command,
          status: 'accepted',
          response: next,
          completed_at: clock.now().toISOString(),
        })
        return { settings: next }
      },
    )
    if ('error' in result) throw new CommandError(result.error)
    return result.settings
  }
  return {
    execute,
    /** Principal is the existing routes.authenticate result, never body JSON. */
    async handle(request: Request, principal: Principal): Promise<Response> {
      let input: unknown
      try {
        input = await request.json()
      } catch {
        fail('invalid_input', 'Expected a JSON body')
      }
      const command = C.PluginCommandSchema.parse(input)
      const settings = await execute(principal, command)
      return Response.json({ request_id: command.request_id, status: 'applied', ...settings })
    },
  }
}
