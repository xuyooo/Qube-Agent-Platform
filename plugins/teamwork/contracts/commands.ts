import { z } from 'zod'
import {
  EvidenceSchema,
  IdSchema,
  PrioritySchema,
  SubmissionSchema,
  VersionSchema,
} from './model.js'

export const CommandNameSchema = z.enum([
  'update_draft',
  'set_priority',
  'start',
  'pause',
  'cancel',
  'resume',
  'retry',
  'submit_review',
  'accept',
  'rework',
  'resolve_execution',
  'resolve_resource',
])
const envelope = { request_id: IdSchema, expected_version: VersionSchema }
export const DraftFieldsSchema = z.strictObject({
  title: z.string().min(1),
  brief: z.string(),
  acceptance: z.array(z.string().min(1)).min(1),
  coordinator_id: IdSchema,
})
export const CreateTaskInputSchema = DraftFieldsSchema.extend({
  request_id: IdSchema,
  priority: PrioritySchema.default('normal'),
})
export const TaskCommandSchema = z.discriminatedUnion('command', [
  z.strictObject({ ...envelope, command: z.literal('update_draft'), draft: DraftFieldsSchema }),
  z.strictObject({ ...envelope, command: z.literal('set_priority'), priority: PrioritySchema }),
  z.strictObject({ ...envelope, command: z.literal('start') }),
  z.strictObject({ ...envelope, command: z.literal('pause') }),
  z.strictObject({ ...envelope, command: z.literal('cancel') }),
  z.strictObject({ ...envelope, command: z.literal('resume') }),
  z.strictObject({ ...envelope, command: z.literal('retry'), run_id: IdSchema }),
  z.strictObject({
    ...envelope,
    command: z.literal('submit_review'),
    submission: SubmissionSchema,
  }),
  z.strictObject({
    ...envelope,
    command: z.literal('accept'),
    result_run_id: IdSchema,
    submission_digest: IdSchema,
  }),
  z.strictObject({ ...envelope, command: z.literal('rework'), reason: z.string().min(1) }),
  z.strictObject({
    ...envelope,
    command: z.literal('resolve_execution'),
    run_id: IdSchema,
    outcome: z.enum(['succeeded', 'failed', 'interrupted']),
    evidence: EvidenceSchema,
  }),
  z.strictObject({
    ...envelope,
    command: z.literal('resolve_resource'),
    resource_id: IdSchema,
    op_id: IdSchema,
    evidence: EvidenceSchema,
  }),
])
export const PluginCommandSchema = z.strictObject({
  ...envelope,
  command: z.enum(['enable', 'drain', 'disable']),
})
export type TaskCommand = z.infer<typeof TaskCommandSchema>
export type CommandName = z.infer<typeof CommandNameSchema>
export type CreateTaskInput = z.input<typeof CreateTaskInputSchema>
export type PluginCommand = z.infer<typeof PluginCommandSchema>
