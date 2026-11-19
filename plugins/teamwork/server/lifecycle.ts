import * as C from '../contracts/index.js'
import { fail } from './authz.js'
import type { LifecycleGuard, Repos } from './ports.js'
import { readSettings } from './protocol.js'

export interface LifecycleDependencies {
  repos: Repos
  /** Host authorization, not actor.kind as proof. Called before command replay.
   * Resolve the authenticated identity/role; never accept an HTTP body actor. */
  isAdministrator(actor: C.Actor): Promise<boolean>
}

const denied = (reason: Exclude<C.GuardOutcome, { allowed: true }>['reason']): C.GuardOutcome =>
  ({ allowed: false, reason })

export function createLifecycleGuard(deps: LifecycleDependencies): LifecycleGuard {
  const { repos } = deps
  async function administrator(actor: C.Actor) {
    return actor.kind === 'admin' && !!actor.id && await deps.isAdministrator(actor)
  }
  async function shutdown(tx: C.Tx): Promise<C.GuardOutcome> {
    // This is a global (all-owner) durable query, not a recent-event heuristic.
    // Every nonterminal started task blocks, including paused and in_review.
    const page = await repos.unsettledTasks(tx, { limit: 1 })
    if (page.items.length || page.total || page.next_cursor) return denied('in_flight')

    // D1 currently excludes done/cancelled and ordinary backlog unconditionally.
    // Empty therefore cannot prove absence of active Runs, late resource operations
    // or orphan cleanup. Do not turn this incomplete inventory into permission.
    // Replace only after the repository provides a complete shutdown inventory;
    // normal done + sealed/read_only retained outputs must remain valid.
    fail('unavailable', 'Shutdown inventory does not cover terminal task resources')
  }
  return {
    async canStart(tx, actor) {
      if (!actor.id || !['owner', 'admin'].includes(actor.kind)) return denied('unauthorized')
      const settings = await readSettings(repos, tx, true)
      if (settings.lifecycle === 'active') return { allowed: true }
      return denied(settings.lifecycle === 'draining' ? 'draining' : 'disabled')
    },
    async canContinue(tx, raw) {
      // Callers acquire Settings before Task; this reacquires that same row lock.
      const settings = await readSettings(repos, tx, true)
      if (settings.lifecycle === 'disabled') return denied('disabled')
      const parsed = C.TaskSchema.safeParse(raw)
      if (!parsed.success) return denied('unauthorized')
      const task = parsed.data
      // Continuation must never act as a second start path for ordinary backlog.
      if (!task.started_at || !task.workflow_snapshot ||
          !['ready', 'in_progress', 'blocked', 'in_review'].includes(task.status))
        return denied('unauthorized')
      // Controls, epochs, unknown and resource safety remain T1/T2/T3/T5's checks.
      // Draining permits existing work, retries, review and rework to converge.
      return { allowed: true }
    },
    async canChange(tx, actor, raw) {
      if (!(await administrator(actor))) return denied('unauthorized')
      const command = C.PluginCommandSchema.parse(raw)
      const settings = await readSettings(repos, tx, true)
      if (settings.version !== command.expected_version)
        fail('version_conflict', 'Plugin settings version changed')
      if (command.command === 'disable') return shutdown(tx)
      if (command.command === 'drain' && settings.lifecycle === 'disabled')
        return denied('disabled')
      return { allowed: true }
    },
    async canUninstall(tx, actor) {
      if (!(await administrator(actor))) return denied('unauthorized')
      await readSettings(repos, tx, true)
      return shutdown(tx)
    },
  }
}
