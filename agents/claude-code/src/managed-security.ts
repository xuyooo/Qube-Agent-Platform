import { createHash, randomUUID, timingSafeEqual } from 'node:crypto'

// Evaluated before config/SDK startup. Never export or put this secret in child options.
const token = process.env.MANAGED_RUNTIME_TOKEN
delete process.env.MANAGED_RUNTIME_TOKEN
const workspaceId = process.env.WORKSPACE_ID
const tokenDigest = token && /^[A-Za-z0-9+/_=-]{43,}$/.test(token)
  ? createHash('sha256').update(token).digest() : null

export const runtimeInstanceId = randomUUID()
export const managedWorkspaceId = workspaceId
export const managedConfigured = Boolean(tokenDigest && workspaceId)

export function authenticateManaged(headers: Headers): boolean {
  const value = headers.get('authorization')
  // Headers joins duplicate values with a comma, which this grammar rejects.
  if (!tokenDigest || !value || !/^Bearer [A-Za-z0-9+/_=-]+$/.test(value)) return false
  return timingSafeEqual(tokenDigest, createHash('sha256').update(value.slice(7)).digest())
}

export function safeChildEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const result = { ...env }
  delete result.MANAGED_RUNTIME_TOKEN
  delete result.WORKSPACE_TOKEN
  return result
}
