import { z } from 'zod'
import {
  ActorSchema,
  ArtifactSchema,
  EvidenceSchema,
  IdSchema,
  ResourceSchema,
  RunRefSchema,
  RunSchema,
  SubmissionSchema,
  TaskSchema,
  TimestampSchema,
  VersionSchema,
  WorkItemSchema,
} from './model.js'

export const ReconcileJobSchema = z.strictObject({
  task_id: IdSchema,
  owner_id: IdSchema,
  reason: z.enum(['command', 'execution', 'resource', 'input', 'sweep', 'member']),
  dedupe_key: IdSchema,
  not_before: TimestampSchema.nullable(),
})
export type ReconcileJob = z.infer<typeof ReconcileJobSchema>
export const ContextInputSchema = z.strictObject({ run_ref: RunRefSchema, actor: ActorSchema })
export const ContextSchema = z.strictObject({
  task: TaskSchema,
  run: RunSchema,
  work_items: z.array(WorkItemSchema),
  resources: z.array(ResourceSchema),
  prompt: z.string(),
  input_ids: z.array(IdSchema),
  output_path: z.string().min(1),
})
export type ContextInput = z.infer<typeof ContextInputSchema>
/** Owner-scoped pre-prepare read; session/execution identities need not exist yet. */
export const InitialContextInputSchema = z.strictObject({ task_id: IdSchema, run_id: IdSchema })
export type InitialContextInput = z.infer<typeof InitialContextInputSchema>
export type Context = z.infer<typeof ContextSchema>
export const ResourceOperationInputSchema = z.strictObject({
  task_id: IdSchema,
  resource_id: IdSchema,
  op_id: IdSchema,
  expected_version: VersionSchema,
  actor: ActorSchema,
})
export const ResourceOutcomeSchema = z.strictObject({
  state: z.enum(['ready', 'pending', 'uncertain', 'blocked']),
  resources: z.array(ResourceSchema),
  evidence: EvidenceSchema.nullable(),
})
export type ResourceOperationInput = z.infer<typeof ResourceOperationInputSchema>
export type ResourceOutcome = z.infer<typeof ResourceOutcomeSchema>
export const ReviewInputSchema = z.strictObject({
  task_id: IdSchema,
  submission: SubmissionSchema,
  actor: ActorSchema,
})
export type ReviewInput = z.infer<typeof ReviewInputSchema>
// Canonical absolute POSIX paths. Adapters must also reject symlinks and replacements.
export const AfsPathSchema = z
  .string()
  .regex(/^\/(?:[A-Za-z0-9._-]+\/)*[A-Za-z0-9._-]+$/)
  .refine((path) => path.split('/').every((part) => part !== '.' && part !== '..'))
export const AfsOperationSchema = z.strictObject({
  owner_id: IdSchema,
  task_id: IdSchema,
  workspace_id: IdSchema.nullable(),
  resource_id: IdSchema,
  external_id: IdSchema.nullable(),
  op_id: IdSchema,
  // Resource.op_attempt increases for each NEW operation ID, never resets.
  op_attempt: z.number().int().positive().max(2147483647),
  operation: z.enum(['create', 'mount', 'seal', 'unmount', 'revoke']),
  path: AfsPathSchema,
})
export const AfsObservationSchema = z.strictObject({
  external_id: IdSchema.nullable(),
  mode: z.enum(['read_write', 'read_only', 'absent', 'unknown']),
  observed_at: TimestampSchema,
  digest: z.string().nullable(),
})
export const AfsOutcomeSchema = z.discriminatedUnion('outcome', [
  z.strictObject({ outcome: z.literal('confirmed'), observation: AfsObservationSchema }),
  z.strictObject({ outcome: z.literal('uncertain'), error: z.string() }),
  z.strictObject({
    outcome: z.literal('rejected'),
    error: z.string(),
    definitely_not_applied: z.literal(true),
  }),
])
export type AfsOperation = z.infer<typeof AfsOperationSchema>
export type AfsObservation = z.infer<typeof AfsObservationSchema>
export type AfsOutcome = z.infer<typeof AfsOutcomeSchema>
/** Owner scope comes from the authenticated factory/job, never HTTP payload. */
export const AfsEvidenceUnknownSchema = z.strictObject({
  outcome: z.literal('unknown'),
  reason: z.enum([
    'missing_evidence',
    'unavailable',
    'unsupported',
    'binding_mismatch',
    'not_invalidated',
    'not_immutable',
    'content_changed',
    'unsafe_path',
  ]),
})
export const AfsInvalidationOutcomeSchema = z.discriminatedUnion('outcome', [
  z.strictObject({
    outcome: z.literal('invalidated'),
    operation: AfsOperationSchema,
    source: z.literal('afs-evidence-v1'),
    receipt_id: IdSchema,
    covers_all_late_applications: z.literal(true),
    checked_at: TimestampSchema,
  }),
  AfsEvidenceUnknownSchema,
])
export type AfsInvalidationOutcome = z.infer<typeof AfsInvalidationOutcomeSchema>
const sealedOperation = AfsOperationSchema.extend({
  operation: z.literal('seal'),
  external_id: IdSchema,
})
export const AfsArtifactVerificationInputSchema = z
  .strictObject({
    operation: sealedOperation,
    submission: SubmissionSchema,
    artifacts: z.array(ArtifactSchema),
  })
  .superRefine((input, ctx) => {
    const ids = input.submission.artifact_ids
    const paths = new Set<string>()
    if (
      new Set(ids).size !== ids.length ||
      ids.length !== input.artifacts.length ||
      new Set(input.artifacts.map((a) => a.id)).size !== ids.length
    )
      ctx.addIssue({
        code: 'custom',
        message: 'Manifest IDs must form the exact unique submission set',
      })
    for (const a of input.artifacts) {
      if (
        !ids.includes(a.id) ||
        a.task_id !== input.operation.task_id ||
        a.run_id !== input.submission.run_id ||
        !AfsPathSchema.safeParse(a.path).success ||
        !a.path.startsWith(`${input.operation.path}/`) ||
        paths.has(a.path)
      )
        ctx.addIssue({ code: 'custom', message: 'Unsafe or incorrectly bound artifact' })
      paths.add(a.path)
    }
    if (!/^sha256:[a-f0-9]{64}$/.test(input.submission.digest))
      ctx.addIssue({ code: 'custom', message: 'Submission requires a SHA-256 manifest digest' })
  })
export type AfsArtifactVerificationInput = z.infer<typeof AfsArtifactVerificationInputSchema>
export const AfsArtifactVerificationOutcomeSchema = z.discriminatedUnion('outcome', [
  z.strictObject({
    outcome: z.literal('verified'),
    operation: sealedOperation,
    run_id: IdSchema,
    submitted_at: TimestampSchema,
    digest: z.string().regex(/^sha256:[a-f0-9]{64}$/),
    source: z.literal('afs-evidence-v1'),
    snapshot_id: IdSchema,
    checked_at: TimestampSchema,
  }),
  AfsEvidenceUnknownSchema,
])
export type AfsArtifactVerificationOutcome = z.infer<typeof AfsArtifactVerificationOutcomeSchema>
/** Fixed tuple order, UTF-8 JSON without whitespace, then SHA-256 by the adapter.
 * Verification validates schema and recomputes checksums before serialization.
 * Seal op ID/attempt are bound by the receipt, not this pre-seal submission digest.
 */
export function afsArtifactManifest({
  operation: o,
  submission: s,
  artifacts,
}: Omit<AfsArtifactVerificationInput, 'operation'> & {
  operation: Pick<
    AfsOperation,
    'owner_id' | 'task_id' | 'resource_id' | 'workspace_id' | 'external_id' | 'path'
  >
}): string {
  return JSON.stringify([
    'teamwork-artifacts-v1',
    [o.owner_id, o.task_id, o.resource_id, o.workspace_id, o.external_id, o.path],
    [
      s.run_id,
      s.submitted_at,
      s.summary,
      s.criteria_evidence.map((e) => [e.criterion, e.evidence]),
    ],
    [...artifacts]
      .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
      .map((a) => [
        a.id,
        a.task_id,
        a.run_id,
        a.work_item_id,
        a.path,
        a.checksum,
        a.size_bytes,
        a.media_type,
        a.created_at,
      ]),
  ])
}
export const GuardOutcomeSchema = z.discriminatedUnion('allowed', [
  z.strictObject({ allowed: z.literal(true) }),
  z.strictObject({
    allowed: z.literal(false),
    reason: z.enum(['unauthorized', 'disabled', 'draining', 'in_flight', 'protocol_mismatch']),
  }),
])
export type GuardOutcome = z.infer<typeof GuardOutcomeSchema>
export const ReconcileOutcomeSchema = z.strictObject({
  task_id: IdSchema,
  state: z.enum(['idle', 'progressed', 'blocked']),
  next_run_at: TimestampSchema.nullable(),
})
export type ReconcileOutcome = z.infer<typeof ReconcileOutcomeSchema>
