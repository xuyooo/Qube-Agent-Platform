import { createHash, randomUUID, timingSafeEqual } from 'node:crypto'

// Statically imported by the ACP HTTP module before any child is started.
const token = process.env.MANAGED_RUNTIME_TOKEN
delete process.env.MANAGED_RUNTIME_TOKEN
const digest = token && /^[A-Za-z0-9+/_=-]{43,}$/.test(token)
  ? createHash('sha256').update(token).digest()
  : null

export function managedRuntimeEnabled(workspaceId: string | undefined): boolean {
  return Boolean(workspaceId && digest)
}

export function managedRuntimeIdentity(workspaceId: string | undefined) {
  return {
    workspaceId,
    instanceId: randomUUID(),
    configured: managedRuntimeEnabled(workspaceId),
    authenticate(headers: Headers): boolean {
      const value = headers.get('authorization')
      return !!digest && !!value && /^Bearer [A-Za-z0-9+/_=-]+$/.test(value) &&
        timingSafeEqual(digest, createHash('sha256').update(value.slice(7)).digest())
    },
  }
}
