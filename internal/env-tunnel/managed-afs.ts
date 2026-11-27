import { readFileSync } from 'node:fs'

const controllerMethods = [
  'Identify', 'Apply', 'Inspect', 'ReadEvidence', 'ReadSnapshot',
] as const
type ControllerMethod = (typeof controllerMethods)[number]

export type ManagedAfsRequest = {
  op: 'teamwork-managed-afs'
  input: Record<string, unknown>
} & (
  | { method: 'Identify' }
  | { method: Exclude<ControllerMethod, 'Identify'>; providerId: string }
  | { method: 'ApplyAttachment'; workspaceId: string }
)

export const providerIdPattern = /^[a-f0-9]{64}(?![\s\S])/
const workspaceIdPattern = /^[a-z0-9](?:[a-z0-9-]{0,57}[a-z0-9])?(?![\s\S])/

export function managedAfsRequest(raw: unknown): ManagedAfsRequest {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Invalid managed AFS RPC')
  const { op, method, providerId, workspaceId, input } = raw as Record<string, unknown>
  if (op !== 'teamwork-managed-afs' || !input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Invalid managed AFS RPC')
  }
  const common = { op: 'teamwork-managed-afs' as const, input: input as Record<string, unknown> }
  if (method === 'ApplyAttachment' && typeof workspaceId === 'string' && workspaceIdPattern.test(workspaceId)) {
    return { ...common, method, workspaceId }
  }
  if (method === 'Identify') return { ...common, method }
  if (
    typeof method === 'string' &&
    controllerMethods.some(value => value === method) &&
    typeof providerId === 'string' && providerIdPattern.test(providerId)
  ) return { ...common, method: method as Exclude<ControllerMethod, 'Identify'>, providerId }
  throw new Error('Invalid managed AFS RPC identity')
}

export function managedAfsCredentials(env: NodeJS.ProcessEnv) {
  const { AFS_MANAGED_TLS_CA: ca, AFS_MANAGED_TLS_CERT: cert, AFS_MANAGED_TLS_KEY: key } = env
  if (!ca || !cert || !key) throw new Error('Managed AFS TLS credentials unavailable')
  return { ca: readFileSync(ca), cert: readFileSync(cert), key: readFileSync(key) }
}

export function managedAfsAddress(request: ManagedAfsRequest, env: NodeJS.ProcessEnv) {
  const namespace = env.K8S_NAMESPACE || 'default'
  return request.method === 'ApplyAttachment'
    ? 'tos-' + request.workspaceId + '.' + namespace + '.svc:9103'
    : env.AFS_MANAGED_CONTROLLER_ADDR || 'teamwork-afs-controller.' + namespace + '.svc:9102'
}

export function managedAfsReply(request: ManagedAfsRequest, raw: unknown): unknown {
  if (request.method !== 'ReadSnapshot') return raw
  if (!raw || typeof raw !== 'object' || !('data' in raw) || !Buffer.isBuffer(raw.data)) {
    throw new Error('Invalid managed snapshot result')
  }
  return { ...raw, data: raw.data.toString('base64') }
}
