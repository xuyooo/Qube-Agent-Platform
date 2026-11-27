import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

type Binding = { nativeSessionId: string; ownerId: string; ownerRef: string }
function pathKey(sessionId: string) {
  return createHash('sha256').update(sessionId).digest('hex')
}

/** Session binding is PVC-backed. The execution/fence registry is per instance. */
export function managedAcpBindings(workspaceDir: string, runtime: string) {
  const root = join(process.env.HOME ?? join(workspaceDir, '.home'), '.managed-acp', runtime)
  const bindings = join(root, 'bindings')
  const owned = join(root, 'owned')
  const path = (sessionId: string) => join(bindings, pathKey(sessionId))
  const alias = (sessionId: string) => join(owned, pathKey(sessionId))
  return {
    owns(sessionId: string) {
      return existsSync(path(sessionId)) || existsSync(alias(sessionId))
    },
    read(sessionId: string): Binding | null {
      let raw: string
      try {
        raw = readFileSync(path(sessionId), 'utf8')
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
        throw error
      }
      const row = JSON.parse(raw) as Partial<Binding>
      if (!row || !row.nativeSessionId || !row.ownerId || !row.ownerRef ||
          [row.nativeSessionId, row.ownerId, row.ownerRef].some(value => typeof value !== 'string')) {
        throw new Error('Invalid managed ACP session binding')
      }
      return { nativeSessionId: row.nativeSessionId, ownerId: row.ownerId, ownerRef: row.ownerRef }
    },
    create(sessionId: string, binding: Binding) {
      mkdirSync(bindings, { recursive: true, mode: 0o700 })
      mkdirSync(owned, { recursive: true, mode: 0o700 })
      // Keep native ids out of ordinary endpoints, including after a restart.
      writeFileSync(alias(binding.nativeSessionId), '', { mode: 0o600 })
      writeFileSync(path(sessionId), JSON.stringify(binding), { mode: 0o600, flag: 'wx' })
    },
  }
}

export function acpBridgeSessionId(sessionId: string): string {
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}(?![\s\S])/.test(sessionId)
    ? sessionId
    : pathKey(sessionId)
}
