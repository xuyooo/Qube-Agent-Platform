import { z } from 'zod'
import { CommandNameSchema } from './commands.js'
import {
  ArtifactSchema,
  EventSchema,
  IdSchema,
  LifecycleSchema,
  PrioritySchema,
  RunSchema,
  SessionBindingSchema,
  SubmissionSchema,
  TaskSchema,
  TaskStatusSchema,
  TimestampSchema,
  VersionSchema,
  WorkItemSchema,
} from './model.js'

export const PageQuerySchema = z.strictObject({
  cursor: IdSchema.optional(),
  limit: z.number().int().min(1).max(100).default(30),
})
export function pageSchema<T extends z.ZodType>(item: T) {
  return z.strictObject({
    items: z.array(item),
    next_cursor: IdSchema.nullable(),
    total: VersionSchema,
  })
}
export interface Page<T> {
  items: T[]
  next_cursor: string | null
  total: number
}
export const ProgressSchema = z.strictObject({
  planning_frozen: z.boolean(),
  required_total: VersionSchema,
  required_accepted: VersionSchema,
  submitted: VersionSchema,
  unmet_dependencies: VersionSchema,
  running_agents: VersionSchema,
  latest_progress: z.string().nullable(),
})
export const TaskSummarySchema = z.strictObject({
  task: TaskSchema,
  progress: ProgressSchema,
  allowed_commands: z.array(CommandNameSchema),
  badges: z.array(
    z.enum(['waiting_input', 'retry_due', 'cancelling', 'unknown', 'suspected_stall']),
  ),
  current_member_ids: z.array(IdSchema),
})
export const TaskDetailSchema = TaskSummarySchema.extend({
  current_submission: SubmissionSchema.nullable(),
  serverTime: TimestampSchema,
  snapshotVersion: IdSchema,
})
export const BoardQuerySchema = z.strictObject({
  coordinator_id: IdSchema.optional(),
  member_id: IdSchema.optional(),
  priority: PrioritySchema.optional(),
  q: z.string().optional(),
  columns: z.partialRecord(TaskStatusSchema, PageQuerySchema).default({}),
})
export const BoardSnapshotSchema = z.strictObject({
  columns: z.record(TaskStatusSchema, pageSchema(TaskSummarySchema)),
  serverTime: TimestampSchema,
  snapshotVersion: IdSchema,
  metrics: z.strictObject({
    tasks: VersionSchema,
    running_runs: VersionSchema,
    waiting_input: VersionSchema,
    retry_due: VersionSchema,
    in_review: VersionSchema,
  }),
})
export const CommandResponseSchema = z.strictObject({
  request_id: IdSchema,
  status: z.enum(['applied', 'accepted']),
  task_id: IdSchema,
  version: VersionSchema,
})
export const ApiErrorSchema = z.strictObject({
  status: z.union([z.literal(400), z.literal(404), z.literal(409), z.literal(426), z.literal(503)]),
  code: z.enum([
    'invalid_input',
    'not_found',
    'version_conflict',
    'idempotency_conflict',
    'invalid_transition',
    'protocol_mismatch',
    'unavailable',
  ]),
  message: z.string(),
})
export const InputRequestSchema = z.strictObject({
  request_id: IdSchema,
  expected_version: VersionSchema,
  text: z.string().min(1),
})
export const RespondRequestSchema = z.strictObject({
  request_id: IdSchema,
  expected_version: VersionSchema,
  run_id: IdSchema,
  session_id: IdSchema,
  answers: z.record(z.string(), z.string()),
})
export const InputRecordSchema = z.strictObject({
  id: IdSchema,
  task_id: IdSchema,
  actor_id: IdSchema,
  request_id: IdSchema,
  text: z.string(),
  created_at: TimestampSchema,
  consumed_by_run_id: IdSchema.nullable(),
})
export const CapabilitiesSchema = z.strictObject({
  protocol_major: z.literal(1),
  lifecycle: LifecycleSchema,
  settings_version: VersionSchema.optional(),
  workerReady: z.boolean(),
  members: z.boolean(),
  runtimes: z.array(
    z.strictObject({
      runtime: z.enum(['claude-code', 'codex', 'goose', 'dsh']),
      managed_execution: z.boolean(),
      targeted_interrupt: z.boolean(),
      fence: z.boolean(),
      mount_probe: z.boolean(),
    }),
  ),
})
export const InvalidationEventSchema = z.strictObject({
  id: z.string().regex(/^[0-9]+$/),
  task_id: IdSchema,
  version: VersionSchema,
  serverTime: TimestampSchema,
})
export const WorkItemsPageSchema = pageSchema(WorkItemSchema)
export const RunsPageSchema = pageSchema(RunSchema)
export const SessionsPageSchema = pageSchema(SessionBindingSchema)
export const ArtifactsPageSchema = pageSchema(ArtifactSchema)
export const ActivityPageSchema = pageSchema(EventSchema)
export type PageQuery = z.input<typeof PageQuerySchema>
export type BoardQuery = z.input<typeof BoardQuerySchema>
export type BoardSnapshot = z.infer<typeof BoardSnapshotSchema>
export type TaskDetail = z.infer<typeof TaskDetailSchema>
export type TaskSummary = z.infer<typeof TaskSummarySchema>
export type CommandResponse = z.infer<typeof CommandResponseSchema>
export type ApiError = z.infer<typeof ApiErrorSchema>
export type InputRequest = z.infer<typeof InputRequestSchema>
export type RespondRequest = z.infer<typeof RespondRequestSchema>
export type InputRecord = z.infer<typeof InputRecordSchema>
export type Capabilities = z.infer<typeof CapabilitiesSchema>
export type InvalidationEvent = z.infer<typeof InvalidationEventSchema>
