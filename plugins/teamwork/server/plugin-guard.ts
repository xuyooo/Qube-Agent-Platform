import { PluginGuardInputSchema } from '../../../internal/types/plugin-extensions.js'
import { CommandError } from './authz.js'
import type { LifecycleGuard, PluginGuard, Repos } from './ports.js'
import { readSettings } from './protocol.js'

/** A frozen PluginGuard is a preflight only. Host MUST hold the same Settings
 * lock across its final domain check and install/enable-state write. Returning
 * from check releases this transaction; registration alone is not mutual exclusion.
 * Until U1 supplies that transactional integration, a positive preflight must
 * not authorize a standalone Host write. */
export function createPluginGuard(deps: { repos: Repos; lifecycle: LifecycleGuard }): PluginGuard {
  return {
    async check(raw) {
      const parsed = PluginGuardInputSchema.safeParse(raw)
      if (!parsed.success || parsed.data.plugin_id !== 'teamwork' ||
          parsed.data.principal.role !== 'admin')
        return { allowed: false, code: 'not_found', message: 'Plugin not found' }
      const input = parsed.data
      const actor = { id: input.principal.id, kind: 'admin' as const }
      try {
        const outcome = await deps.repos.withTx(async tx => {
          const settings = await readSettings(deps.repos, tx, true)
          return input.operation === 'uninstall'
            ? deps.lifecycle.canUninstall(tx, actor)
            : deps.lifecycle.canChange(tx, actor, {
                command: 'disable', request_id: 'host-preflight', expected_version: settings.version,
              })
        })
        if (!outcome.allowed)
          return { allowed: false, code: outcome.reason, message: `Plugin change denied: ${outcome.reason}` }
        // Frozen check(input) has neither a Host mutation callback nor a shared Tx.
        // Never return permission that can race an enable/start after this read.
        return { allowed: false, code: 'atomic_change_required', message: 'Host plugin mutation requires a shared lifecycle transaction' }
      } catch (error) {
        return { allowed: false, code: error instanceof CommandError ? error.body.code : 'unavailable',
          message: error instanceof CommandError ? error.body.message : 'Plugin lifecycle check unavailable' }
      }
    },
  }
}
