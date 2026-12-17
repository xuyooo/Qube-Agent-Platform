import { z } from 'zod'
import {
  ArtifactSchema,
  IdSchema,
  RunRefSchema,
  SubmissionSchema,
  VersionSchema,
  WorkItemSchema,
} from './model.js'
import { ContextSchema } from './operations.js'

const write = { run_ref: RunRefSchema, request_id: IdSchema, expected_version: VersionSchema }
export const GetContextInputSchema = z.strictObject({ run_ref: RunRefSchema })
export const ReportInputSchema = z.strictObject({ ...write, result: SubmissionSchema })
export const SubmitReviewInputSchema = ReportInputSchema
/** Declared metadata, not trusted byte verification. Identity/path root/time are server-owned. */
export const RegisterArtifactInputSchema = z.strictObject({
  ...write,
  relative_path: z
    .string()
    .regex(/^(?:[A-Za-z0-9._-]+\/)*[A-Za-z0-9._-]+$/)
    .refine((path) => path.split('/').every((part) => part !== '.' && part !== '..')),
  checksum: ArtifactSchema.shape.checksum,
  size_bytes: ArtifactSchema.shape.size_bytes,
  media_type: ArtifactSchema.shape.media_type,
})
export const PlannedItemSchema = z.strictObject({
  id: IdSchema,
  assignee_id: IdSchema,
  title: z.string().min(1),
  criteria: z.array(z.string().min(1)).min(1),
  required: z.boolean(),
  dependency_ids: z.array(IdSchema),
})
export const PlanItemsInputSchema = z.strictObject({
  ...write,
  items: z.array(PlannedItemSchema).min(1),
  freeze: z.boolean(),
})
export const AcceptItemInputSchema = z.strictObject({
  ...write,
  work_item_id: IdSchema,
  result_run_id: IdSchema,
  submission_digest: IdSchema,
})
export const ReworkItemInputSchema = z.strictObject({
  ...write,
  work_item_id: IdSchema,
  result_run_id: IdSchema,
  reason: z.string().min(1),
})
export const ToolWriteOutcomeSchema = z.strictObject({
  request_id: IdSchema,
  task_id: IdSchema,
  version: VersionSchema,
  status: z.enum(['applied', 'accepted']),
})
export const PlanItemsOutcomeSchema = ToolWriteOutcomeSchema.extend({
  items: z.array(WorkItemSchema),
})
export const RegisterArtifactOutcomeSchema = ToolWriteOutcomeSchema.extend({
  artifact: ArtifactSchema,
})
export type RegisterArtifactInput = z.infer<typeof RegisterArtifactInputSchema>
export type RegisterArtifactOutcome = z.infer<typeof RegisterArtifactOutcomeSchema>
export const GetContextOutcomeSchema = ContextSchema
export type GetContextInput = z.infer<typeof GetContextInputSchema>
export type ReportInput = z.infer<typeof ReportInputSchema>
export type SubmitReviewInput = z.infer<typeof SubmitReviewInputSchema>
export type PlanItemsInput = z.infer<typeof PlanItemsInputSchema>
export type AcceptItemInput = z.infer<typeof AcceptItemInputSchema>
export type ReworkItemInput = z.infer<typeof ReworkItemInputSchema>
export type ToolWriteOutcome = z.infer<typeof ToolWriteOutcomeSchema>
export type PlanItemsOutcome = z.infer<typeof PlanItemsOutcomeSchema>
