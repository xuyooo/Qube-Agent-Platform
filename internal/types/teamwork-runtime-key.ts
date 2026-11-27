import { createHmac } from 'node:crypto'
import { readFileSync } from 'node:fs'

const keyPattern = /^[A-Za-z0-9_-]{43}(?![\s\S])/

export function isTeamworkRuntimeKey(key: unknown): key is string {
  return typeof key === 'string' && keyPattern.test(key) &&
    Buffer.from(key, 'base64url').toString('base64url') === key
}

export function readTeamworkRuntimeKey(path: string): string {
  const key = readFileSync(path, 'utf8').trim()
  if (!isTeamworkRuntimeKey(key)) throw new Error('Invalid Teamwork Runtime key')
  return key
}

/** Generates a per-workspace credential without giving workloads the environment key. */
export function teamworkRuntimeBearer(key: string, workspaceId: string): string {
  return createHmac('sha256', Buffer.from(key, 'base64url'))
    .update('qap-teamwork-runtime-v1\0')
    .update(workspaceId)
    .digest('base64url')
}
