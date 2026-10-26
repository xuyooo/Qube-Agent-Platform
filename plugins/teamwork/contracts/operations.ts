import { z } from 'zod'
import {
  ActorSchema,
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
export const AfsOperationSchema = z.strictObject({
  task_id: IdSchema,
  workspace_id: IdSchema.nullable(),
  resource_id: IdSchema,
  external_id: IdSchema.nullable(),
  op_id: IdSchema,
  operation: z.enum(['create', 'mount', 'seal', 'unmount', 'revoke']),
  path: z.string().min(1),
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
