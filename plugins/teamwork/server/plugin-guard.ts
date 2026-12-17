import {
  type PluginGuard,
  PluginGuardInputSchema,
  type PluginGuardOutcome,
} from '../../../internal/types/plugin-extensions.js'
import { CommandError } from './authz.js'
import type { LifecycleDependencies } from './lifecycle.js'
import type { Clock, LifecycleGuard } from './ports.js'
import { readSettings } from './protocol.js'

const denied = (code: string, message: string): PluginGuardOutcome => ({
  allowed: false,
  code,
  message,
})

/** Settings are locked before the Host installation write on the same connection. */
export function createPluginGuard(
  deps: LifecycleDependencies & {
    lifecycle: LifecycleGuard
    clock: Clock
  },
): PluginGuard {
  const { repos, lifecycle } = deps
  return {
    async mutate(raw, mutation) {
      const parsed = PluginGuardInputSchema.safeParse(raw)
      if (!parsed.success || parsed.data.plugin_id !== 'teamwork')
        return denied('not_found', 'Plugin not found')
      const input = parsed.data
      // Only the Host's authenticated publisher may upload. It cannot change lifecycle.
      const publishing =
        input.principal.role === 'service' &&
        input.principal.id === 'plugin-admin' &&
        input.operation === 'upsert'
      if (!publishing && input.principal.role !== 'admin')
        return denied('not_found', 'Plugin not found')
      const actor = { id: input.principal.id, kind: 'admin' as const }
      try {
        if (!publishing && !(await deps.isAdministrator(actor)))
          return denied('not_found', 'Plugin not found')
        return await repos.withTx(async (tx) => {
          const settings = await readSettings(repos, tx, true)
          const disabling = input.operation === 'disable' || input.operation === 'uninstall'
          if (disabling) {
            const outcome =
              input.operation === 'uninstall'
                ? await lifecycle.canUninstall(tx, actor)
                : await lifecycle.canChange(tx, actor, {
                    command: 'disable',
                    request_id: 'host-disable',
                    expected_version: settings.version,
                  })
            if (!outcome.allowed) {
              return denied(outcome.reason, `Plugin change denied: ${outcome.reason}`)
            }
          }
          const changed = await mutation({
            executeSql: async (sql, values) => (await tx.query(sql, values)).rowCount ?? 0,
          })
          if (!changed) return denied('not_found', 'Plugin not found')
          if (disabling && settings.lifecycle !== 'disabled') {
            const saved = await repos.saveSettings(
              tx,
              {
                ...settings,
                lifecycle: 'disabled',
                version: settings.version + 1,
                actor,
                updated_at: deps.clock.now().toISOString(),
              },
              settings.version,
            )
            if (!saved) throw new Error('Plugin lifecycle changed within transaction')
          }
          return { allowed: true }
        })
      } catch (error) {
        return error instanceof CommandError
          ? denied(error.body.code, error.body.message)
          : denied('unavailable', 'Plugin lifecycle change unavailable')
      }
    },
  }
}
