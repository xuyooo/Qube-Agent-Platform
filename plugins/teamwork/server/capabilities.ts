import { type Capabilities, CapabilitiesSchema } from '../contracts/index.js'
import { type Principal, authorize } from './authz.js'
import type { Repos } from './ports.js'
import { readSettings } from './protocol.js'

export function createCapabilities(deps: {
  repos: Repos
  members?: boolean
  /** Actual Host worker registration/health and adapter capabilities, not guesses. */
  runtimeStatus(): Promise<Pick<Capabilities, 'workerReady' | 'runtimes'>>
}) {
  return async (principal: Principal): Promise<Capabilities> => {
    authorize(principal)
    const settings = await deps.repos.withTx((tx) => readSettings(deps.repos, tx, false))
    const runtime = await deps.runtimeStatus()
    return CapabilitiesSchema.parse({
      protocol_major: settings.protocol_major,
      lifecycle: settings.lifecycle,
      ...(principal.actor.kind === 'admin' ? { settings_version: settings.version } : {}),
      workerReady: runtime.workerReady,
      runtimes: runtime.runtimes,
      members: deps.members === true,
    })
  }
}
