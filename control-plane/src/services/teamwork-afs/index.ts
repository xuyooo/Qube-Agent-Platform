import { createHash } from 'node:crypto'
import type { Pool } from 'pg'
import { z } from 'zod'
import { TEAMWORK_MOUNT_ROOT, TeamworkMountNameSchema } from '../../../../internal/types/mount-probe.js'
import * as C from '../../../../plugins/teamwork/contracts/index.js'
import type { AfsPort } from '../../../../plugins/teamwork/server/ports.js'
import { createManagedRuntimeTransport } from '../execution/runtime-http'
import { decodeSnapshotFile, verifySnapshot } from './artifacts'
import {
  decodeInvalidation, encodeOperation, objectState, operationState, providerIdentity, providerIdSchema,
  type AfsObjectKey,
} from './evidence'
import type { AfsEnvironment, ManagedAfsTransport } from './transport'

export { createManagedAfsTransport } from './transport'
export type { ManagedAfsTransport } from './transport'

const op = 'teamwork-managed-afs' as const
const bindingSchema = z.object({
  environmentId: C.IdSchema, isBuiltin: z.boolean(), providerId: providerIdSchema,
  owner_id: C.IdSchema, task_id: C.IdSchema, resource_id: C.IdSchema,
  workspace_id: C.IdSchema, path: C.AfsPathSchema,
})
type Binding = z.infer<typeof bindingSchema>
type Runtime = Parameters<typeof createManagedRuntimeTransport>[0]

interface Options {
  pool: Pick<Pool, 'query'>
  transport: ManagedAfsTransport
  selectRuntime(workspaceId: string): Promise<Runtime | null>
}

function keyOf(input: AfsObjectKey): AfsObjectKey {
  const { owner_id, task_id, resource_id, workspace_id, external_id, path } = input
  if (!workspace_id || !path.startsWith(TEAMWORK_MOUNT_ROOT + '/') ||
      !TeamworkMountNameSchema.safeParse(path.slice(TEAMWORK_MOUNT_ROOT.length + 1)).success) {
    throw new Error('Invalid Teamwork managed object')
  }
  return { owner_id, task_id, resource_id, workspace_id, external_id, path }
}

function params(key: AfsObjectKey) {
  return [key.resource_id, key.task_id, key.owner_id, key.workspace_id, key.external_id]
}

function unknown(key: AfsObjectKey): C.AfsObservation {
  return { external_id: key.external_id, mode: 'unknown', observed_at: new Date().toISOString(), digest: null }
}

export function createTeamworkAfs({ pool, transport, selectRuntime }: Options): AfsPort {
  async function placement(key: AfsObjectKey): Promise<AfsEnvironment> {
    const { rows } = await pool.query<AfsEnvironment>(
      `SELECT p.environment_id AS "environmentId", e.is_builtin AS "isBuiltin"
         FROM teamwork_v3_resources r JOIN teamwork_v3_tasks t ON t.id=r.task_id
         JOIN workspaces w ON w.id=r.workspace_id AND w.user_id=t.owner_id
         JOIN workspace_placements p ON p.workspace_id=w.id
         JOIN workspace_placements coordinator ON coordinator.workspace_id=t.coordinator_id
          AND coordinator.environment_id=p.environment_id
         JOIN environments e ON e.id=p.environment_id
        WHERE r.id=$1 AND r.task_id=$2 AND t.owner_id=$3 AND r.workspace_id=$4
          AND ($5::text IS NULL OR r.external_id=$5)`,
      params(key),
    )
    if (!rows[0]) throw new Error('Managed AFS placement unavailable')
    return rows[0]
  }

  async function readBinding(key: AfsObjectKey): Promise<Binding | null> {
    const { rows } = await pool.query<{ response: unknown }>(
      `SELECT c.response
         FROM teamwork_v3_resources r JOIN teamwork_v3_tasks t ON t.id=r.task_id
         JOIN teamwork_v3_commands c ON c.scope_key='teamwork:resource:' || r.id
          AND c.request_id='afs-provider' AND c.status='accepted'
        WHERE r.id=$1 AND r.task_id=$2 AND t.owner_id=$3 AND r.workspace_id=$4
          AND ($5::text IS NULL OR r.external_id=$5)`,
      params(key),
    )
    if (!rows[0]) return null
    const value = bindingSchema.parse(rows[0].response)
    if (
      value.resource_id !== key.resource_id || value.task_id !== key.task_id ||
      value.owner_id !== key.owner_id || value.workspace_id !== key.workspace_id || value.path !== key.path
    ) throw new Error('Managed AFS provider binding mismatch')
    return value
  }

  async function bind(input: C.AfsOperation, key: AfsObjectKey, deadline: number): Promise<Binding> {
    const existing = await readBinding(key)
    if (existing) return existing
    if (input.operation !== 'create') throw new Error('Managed AFS provider not bound')
    const target = await placement(key)
    const provider = providerIdentity.parse(await transport(target, { op, method: 'Identify', input: {} }, deadline))
    const { external_id: _external, ...identity } = key
    const value = bindingSchema.parse({ ...identity, ...target, providerId: provider.provider_id })
    const payload = JSON.stringify(value)
    await pool.query(
      `INSERT INTO teamwork_v3_commands
         (scope_key,request_id,payload_hash,actor,status,response,created_at,completed_at)
       SELECT 'teamwork:resource:' || r.id, 'afs-provider', $7,
              '{"kind":"system","id":"teamwork"}'::jsonb, 'accepted', $8, now(), now()
         FROM teamwork_v3_resources r JOIN teamwork_v3_tasks t ON t.id=r.task_id
         JOIN workspace_placements p ON p.workspace_id=r.workspace_id AND p.environment_id=$9
         JOIN workspace_placements coordinator ON coordinator.workspace_id=t.coordinator_id
          AND coordinator.environment_id=p.environment_id
         JOIN teamwork_v3_commands sent ON sent.scope_key='teamwork:resource:' || r.id
          AND sent.request_id='sent:' || r.op_id AND sent.status='accepted'
        WHERE r.id=$1 AND r.task_id=$2 AND t.owner_id=$3 AND r.workspace_id=$4
          AND r.external_id IS NOT DISTINCT FROM $5 AND r.op_id=$6 AND r.operation='create'
       ON CONFLICT(scope_key,request_id) DO NOTHING`,
      [...params(key), input.op_id, createHash('sha256').update(payload).digest('hex'), payload, target.environmentId],
    )
    const stored = await readBinding(key)
    if (!stored || stored.providerId !== value.providerId || stored.environmentId !== value.environmentId) {
      throw new Error('Managed AFS provider could not be pinned')
    }
    return stored
  }

  async function runtimeFor(key: AfsObjectKey, binding: Binding) {
    const current = await placement(key)
    if (current.environmentId !== binding.environmentId || current.isBuiltin !== binding.isBuiltin) {
      throw new Error('Managed AFS workspace moved to another provider')
    }
    const runtime = await selectRuntime(binding.workspace_id)
    if (!runtime || runtime.workspaceId !== binding.workspace_id) throw new Error('Managed Runtime unavailable')
    return runtime
  }

  async function inspect(binding: Binding, key: AfsObjectKey, deadline: number) {
    const result = objectState.parse(await transport(binding, {
      op, method: 'Inspect', providerId: binding.providerId, input: key,
    }, deadline))
    if (key.external_id && result.external_id !== key.external_id) throw new Error('Managed AFS object changed')
    return result
  }

  async function observe(
    key: AfsObjectKey, binding: Binding, deadline: number, pinned?: Runtime,
  ): Promise<C.AfsObservation> {
    const object = await inspect(binding, key, deadline)
    const runtime = await runtimeFor(key, binding)
    if (pinned && (pinned.instanceId !== runtime.instanceId || pinned.url !== runtime.url)) return unknown(key)
    const remaining = deadline - Date.now()
    if (remaining <= 0) return unknown(key)
    const mount = await createManagedRuntimeTransport(pinned ?? runtime)
      .probeTeamworkMount(key.path.slice(TEAMWORK_MOUNT_ROOT.length + 1), remaining)
    if (mount.outcome !== 'observed') return unknown(key)
    const latest = await inspect(binding, key, deadline)
    if (latest.external_id !== object.external_id || latest.revision !== object.revision) return unknown(key)
    let mode: C.AfsObservation['mode'] = 'unknown'
    if (mount.observation.mode === 'absent') {
      mode = object.created_only && object.mode === 'MANAGED_MODE_READ_WRITE' ? 'read_write' : 'absent'
    } else if (mount.observation.filesystem_type === 'fuse.afs-teamwork') {
      if (object.mode === 'MANAGED_MODE_READ_WRITE' && mount.observation.mode === 'read_write') mode = 'read_write'
      if (object.mode === 'MANAGED_MODE_READ_ONLY' && mount.observation.mode === 'read_only') mode = 'read_only'
    }
    return { external_id: object.external_id, mode, observed_at: mount.observed_at, digest: null }
  }

  return {
    async execute(raw) {
      try {
        const input = C.AfsOperationSchema.parse(raw)
        const key = keyOf(input)
        const deadline = Date.now() + 25_000
        const binding = await bind(input, key, deadline)
        const runtime = await runtimeFor(key, binding)
        let applied = operationState.parse(await transport(binding, {
          op, method: 'Apply', providerId: binding.providerId, input: encodeOperation(input),
        }, deadline))
        if (applied.state === 'MANAGED_STATE_REGISTERED' && providerIdSchema.safeParse(applied.ticket).success) {
          // Use the frozen binding. A provider ticket can only be claimed by the matched workspace sidecar.
          const selected = await runtimeFor(key, binding)
          if (selected.instanceId !== runtime.instanceId) throw new Error('Managed Runtime changed')
          applied = operationState.parse(await transport(binding, {
            op, method: 'ApplyAttachment', workspaceId: binding.workspace_id, input: { ticket: applied.ticket },
          }, deadline))
        }
        if (applied.state !== 'MANAGED_STATE_APPLIED' || !applied.external_id ||
            (key.external_id && key.external_id !== applied.external_id)) throw new Error('Managed AFS outcome uncertain')
        // For a newly created object the domain records its existence before mounting it.
        const observed = await observe(key, binding, deadline, runtime)
        const expected = input.operation === 'seal' ? 'read_only'
          : input.operation === 'unmount' || input.operation === 'revoke' ? 'absent' : 'read_write'
        if (observed.mode !== expected || observed.external_id !== applied.external_id) {
          throw new Error('Managed AFS mount state not confirmed')
        }
        return { outcome: 'confirmed', observation: observed }
      } catch {
        return { outcome: 'uncertain', error: 'Managed AFS operation could not be confirmed' }
      }
    },
    async probe(input) {
      try {
        const key = keyOf(input)
        const bound = await readBinding(key)
        if (bound) return await observe(key, bound, Date.now() + 25_000)
      } catch { /* An unavailable provider or mount provides no affirmative evidence. */ }
      return unknown(input)
    },
    async verifyOperation(raw) {
      try {
        const input = C.AfsOperationSchema.parse(raw)
        const bound = await readBinding(keyOf(input))
        if (!bound) return { outcome: 'unknown', reason: 'missing_evidence' }
        const proof = await transport(bound, {
          op, method: 'ReadEvidence', providerId: bound.providerId, input: encodeOperation(input),
        })
        return decodeInvalidation(proof, input, bound.providerId)
      } catch {
        return { outcome: 'unknown', reason: 'unavailable' }
      }
    },
    async readArtifact(raw, snapshotId, artifactId, offset) {
      const { operation, artifacts } = C.AfsArtifactVerificationInputSchema.parse(raw)
      const artifact = artifacts.find(a => a.id === artifactId)
      const bound = await readBinding(keyOf(operation))
      if (!bound || !artifact || !Number.isSafeInteger(offset) || offset < 0 || offset > artifact.size_bytes)
        throw new Error('Invalid snapshot request')
      const response = await transport(bound, {
        op, method: 'ReadSnapshot', providerId: bound.providerId,
        input: { seal: encodeOperation(operation), path: artifact.path, offset: String(offset) },
      }, Date.now() + 25_000)
      const bytes = decodeSnapshotFile(response, operation, bound.providerId, snapshotId, artifact, offset)
      if (typeof bytes === 'string') throw new Error('Managed snapshot validation failed: ' + bytes)
      return bytes
    },
    async verifyArtifacts(raw) {
      const input = C.AfsArtifactVerificationInputSchema.safeParse(raw)
      if (!input.success) return { outcome: 'unknown', reason: 'unsafe_path' }
      try {
        const { operation } = input.data
        const bound = await readBinding(keyOf(operation))
        if (!bound) return { outcome: 'unknown', reason: 'missing_evidence' }
        const deadline = Date.now() + 25_000
        return await verifySnapshot(input.data, bound.providerId, (path, offset) => transport(bound, {
          op, method: 'ReadSnapshot', providerId: bound.providerId,
          input: { seal: encodeOperation(operation), path, offset: String(offset) },
        }, deadline))
      } catch {
        return { outcome: 'unknown', reason: 'unavailable' }
      }
    },
  }
}
