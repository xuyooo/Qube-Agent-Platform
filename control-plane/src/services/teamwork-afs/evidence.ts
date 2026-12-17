import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import * as C from '../../../../plugins/teamwork/contracts/index.js'
import { providerIdPattern } from '../../../../internal/env-tunnel/managed-afs'

export const afsEvidenceSource = 'afs-evidence-v1'
export const providerIdSchema = z.string().regex(providerIdPattern)
export const providerIdentity = z.object({
  source: z.literal(afsEvidenceSource),
  provider_id: providerIdSchema,
})

export type AfsObjectKey = Pick<
  C.AfsOperation,
  'owner_id' | 'task_id' | 'resource_id' | 'workspace_id' | 'external_id' | 'path'
>

const actions = {
  create: 'MANAGED_ACTION_CREATE',
  mount: 'MANAGED_ACTION_MOUNT',
  unmount: 'MANAGED_ACTION_UNMOUNT',
  seal: 'MANAGED_ACTION_SEAL',
  revoke: 'MANAGED_ACTION_REVOKE',
} as const

export function encodeOperation({ operation, ...input }: C.AfsOperation) {
  return { ...input, action: actions[operation] }
}

export function matchesOperation(raw: unknown, operation: C.AfsOperation) {
  if (!raw || typeof raw !== 'object') return false
  const wire = raw as Record<string, unknown>
  return isDeepStrictEqual(
    { ...wire, workspace_id: wire.workspace_id ?? null, external_id: wire.external_id ?? null },
    encodeOperation(operation),
  )
}

export const objectState = z.object({
  external_id: C.IdSchema,
  mode: z.enum(['MANAGED_MODE_UNKNOWN', 'MANAGED_MODE_READ_WRITE', 'MANAGED_MODE_READ_ONLY', 'MANAGED_MODE_ABSENT']),
  created_only: z.boolean(),
  revision: z.string().regex(/^[1-9][0-9]*(?![\s\S])/),
})
export const operationState = z.object({
  external_id: z.string(),
  state: z.enum([
    'MANAGED_STATE_REGISTERED', 'MANAGED_STATE_APPLYING', 'MANAGED_STATE_APPLIED',
    'MANAGED_STATE_UNCERTAIN', 'MANAGED_STATE_FENCED',
  ]),
  ticket: z.string(),
})

const invalidation = providerIdentity.extend({
  operation: z.unknown(),
  receipt_id: C.IdSchema,
  covers_all_late_applications: z.literal(true),
})

export function decodeInvalidation(
  raw: unknown, operation: C.AfsOperation, providerId: string,
): C.AfsInvalidationOutcome {
  const proof = invalidation.safeParse(raw)
  if (!proof.success) return { outcome: 'unknown', reason: 'missing_evidence' }
  if (proof.data.provider_id !== providerId || !matchesOperation(proof.data.operation, operation)) {
    return { outcome: 'unknown', reason: 'binding_mismatch' }
  }
  return {
    outcome: 'invalidated', operation, source: afsEvidenceSource,
    receipt_id: proof.data.receipt_id, covers_all_late_applications: true,
    checked_at: new Date().toISOString(),
  }
}
