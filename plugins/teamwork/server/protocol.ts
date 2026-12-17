import { ZodError } from 'zod'
import { PluginSettingsSchema, type Tx } from '../contracts/index.js'
import { type Principal, authorize, fail } from './authz.js'
import type { Repos } from './ports.js'

export const PROTOCOL_MAJOR = 1

export async function readSettings(repos: Repos, tx: Tx, lock: boolean) {
  try {
    const settings = await repos.getSettings(tx, lock)
    if (settings.protocol_major !== PROTOCOL_MAJOR)
      fail('protocol_mismatch', 'Unsupported Teamwork protocol')
    return PluginSettingsSchema.parse(settings)
  } catch (error) {
    // D1 validates its persisted row before returning it to the caller.
    if (error instanceof ZodError && error.issues.some((i) => i.path[0] === 'protocol_major'))
      fail('protocol_mismatch', 'Unsupported Teamwork protocol')
    throw error
  }
}

/** Host/client assembly selects the wire carrier; no undeclared header fallback.
 * Missing or malformed versions must be returned as null by the reader. */
export function createProtocolChecker(deps: {
  repos: Repos
  readProtocolMajor(request: Request): number | null
}) {
  return async (request: Request, principal: Principal): Promise<void> => {
    authorize(principal)
    if (deps.readProtocolMajor(request) !== PROTOCOL_MAJOR)
      fail('protocol_mismatch', 'Teamwork protocol major 1 is required')
    await deps.repos.withTx((tx) => readSettings(deps.repos, tx, false))
  }
}
