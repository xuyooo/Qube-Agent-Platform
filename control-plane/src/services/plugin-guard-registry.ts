import type {
  PluginGuard,
  PluginGuardRegistry,
} from '../../../internal/types/plugin-extensions.js'

const guards = new Map<string, PluginGuard>()

/** Host routes and plugin assembly use the same registry. */
export const pluginGuardRegistry: PluginGuardRegistry = {
  register(id, guard) {
    if (guards.has(id)) throw new Error('Plugin guard already registered')
    guards.set(id, guard)
  },
  get(id) {
    return guards.get(id) ?? null
  },
  unregister(id) {
    guards.delete(id)
  },
}
