import { z } from 'zod'
import { ExecutionStatusSchema } from '../../../internal/types/managed-execution.js'

export const IdSchema = z.string().min(1)
export const TimestampSchema = z.iso.datetime({ offset: true })
export const VersionSchema = z.number().int().nonnegative()
export const TaskStatusSchema = z.enum([
  'backlog',
  'ready',
  'in_progress',
  'blocked',
  'in_review',
  'done',
  'cancelled',
])
export const WorkItemStatusSchema = z.enum([
  'ready',
  'running',
  'submitted',
  'blocked',
  'done',
  'cancelled',
])
export const PrioritySchema = z.enum(['low', 'normal', 'high', 'urgent'])
export const RunStatusSchema = ExecutionStatusSchema
export const LifecycleSchema = z.enum(['active', 'draining', 'disabled'])
export const ActorSchema = z.strictObject({
  id: IdSchema,
  kind: z.enum(['owner', 'admin', 'agent', 'system']),
})
export const EvidenceSchema = z.strictObject({
  description: z.string().min(1),
  references: z.array(z.string().min(1)),
  recorded_at: TimestampSchema,
  actor: ActorSchema,
})
export const RunRefSchema = z.strictObject({
  task_id: IdSchema,
  run_id: IdSchema,
  session_id: IdSchema,
  dispatch_epoch: VersionSchema,
})
export const BlockedReasonSchema = z.strictObject({
  code: z.enum([
    'paused',
    'execution_unknown',
    'resource_uncertain',
    'resource_failed',
    'dependency_failed',
    'waiting_resource',
    'execution_failed',
    'review_failed',
    'permission_revoked',
    'member_unavailable',
  ]),
  message: z.string().min(1),
  run_id: IdSchema.nullable(),
  resource_id: IdSchema.nullable(),
})
export const WorkflowSnapshotSchema = z.strictObject({
  template_id: IdSchema,
  version: IdSchema,
  digest: IdSchema,
  coordinator_prompt: z.string(),
  member_prompt: z.string(),
  max_parallel_members: z.number().int().positive(),
})
export const ResourceSummarySchema = z.strictObject({
  total: VersionSchema,
  ready: VersionSchema,
  uncertain: VersionSchema,
  failed: VersionSchema,
  readonly: VersionSchema,
})
export const TaskSchema = z.strictObject({
  id: IdSchema,
  owner_id: IdSchema,
  title: z.string().min(1),
  brief: z.string(),
  acceptance: z.array(z.string().min(1)).min(1),
  priority: PrioritySchema,
  coordinator_id: IdSchema,
  status: TaskStatusSchema,
  version: VersionSchema,
  control_intent: z.enum(['none', 'pause', 'cancel', 'submit_review']),
  dispatch_epoch: VersionSchema,
  blocked_reason: BlockedReasonSchema.nullable(),
  workflow_snapshot: WorkflowSnapshotSchema.nullable(),
  result_run_id: IdSchema.nullable(),
  next_run_at: TimestampSchema.nullable(),
  resources: ResourceSummarySchema,
  created_at: TimestampSchema,
  updated_at: TimestampSchema,
  started_at: TimestampSchema.nullable(),
  ended_at: TimestampSchema.nullable(),
})
export const ArtifactSchema = z.strictObject({
  id: IdSchema,
  task_id: IdSchema,
  work_item_id: IdSchema.nullable(),
  run_id: IdSchema,
  path: z.string().min(1),
  checksum: z.string().regex(/^sha256:[a-f0-9]{64}$/),
  size_bytes: VersionSchema,
  media_type: z.string().min(1),
  created_at: TimestampSchema,
})
export const SubmissionSchema = z.strictObject({
  run_id: IdSchema,
  summary: z.string().min(1),
  artifact_ids: z.array(IdSchema),
  criteria_evidence: z.array(
    z.strictObject({ criterion: z.string().min(1), evidence: z.string().min(1) }),
  ),
  digest: z.string().min(1),
  submitted_at: TimestampSchema,
})
export const WorkItemSchema = z.strictObject({
  id: IdSchema,
  task_id: IdSchema,
  assignee_id: IdSchema,
  title: z.string().min(1),
  criteria: z.array(z.string().min(1)).min(1),
  required: z.boolean(),
  status: WorkItemStatusSchema,
  version: VersionSchema,
  dependency_ids: z.array(IdSchema),
  result_run_id: IdSchema.nullable(),
  submission: SubmissionSchema.nullable(),
  blocked_reason: BlockedReasonSchema.nullable(),
  rework_reason: z.string().nullable(),
  created_at: TimestampSchema,
  updated_at: TimestampSchema,
})
export const PendingResolutionSchema = z.strictObject({
  request_id: IdSchema,
  outcome: z.enum(['succeeded', 'failed', 'interrupted']),
  evidence: EvidenceSchema,
})
export const RunSchema = z.strictObject({
  id: IdSchema,
  task_id: IdSchema,
  work_item_id: IdSchema.nullable(),
  attempt: z.number().int().positive(),
  kind: z.enum(['coordinator', 'member']),
  dispatch_key: IdSchema,
  dispatch_epoch: VersionSchema,
  execution_id: IdSchema.nullable(),
  session_id: IdSchema.nullable(),
  status: RunStatusSchema,
  applied_exec_seq: VersionSchema,
  result: SubmissionSchema.nullable(),
  pending_resolution: PendingResolutionSchema.nullable(),
  outcome_applied_at: TimestampSchema.nullable(),
  failure: z
    .strictObject({ code: z.string().min(1), message: z.string(), safe_to_retry: z.boolean() })
    .nullable(),
  next_retry_at: TimestampSchema.nullable(),
  created_at: TimestampSchema,
  started_at: TimestampSchema.nullable(),
  ended_at: TimestampSchema.nullable(),
  last_event_at: TimestampSchema.nullable(),
})
export const ResourceSchema = z.strictObject({
  id: IdSchema,
  version: VersionSchema,
  task_id: IdSchema,
  workspace_id: IdSchema.nullable(),
  type: z.enum(['share', 'mount']),
  external_id: IdSchema.nullable(),
  state: z.enum([
    'pending',
    'creating',
    'ready',
    'mutating',
    'sealed',
    'releasing',
    'released',
    'uncertain',
    'resolved',
    'failed',
    'orphan',
  ]),
  operation: z.enum(['create', 'mount', 'seal', 'unmount', 'revoke']).nullable(),
  op_id: IdSchema.nullable(),
  op_attempt: VersionSchema,
  lease_until: TimestampSchema.nullable(),
  observed_mode: z.enum(['read_write', 'read_only', 'absent', 'unknown']),
  observed_at: TimestampSchema.nullable(),
  replaced_by: IdSchema.nullable(),
  evidence: EvidenceSchema.nullable(),
  error: z.string().nullable(),
  created_at: TimestampSchema,
  updated_at: TimestampSchema,
})
export const SessionBindingSchema = z.strictObject({
  session_id: IdSchema,
  task_id: IdSchema,
  work_item_id: IdSchema.nullable(),
  workspace_id: IdSchema,
  role: z.enum(['coordinator', 'member']),
  current_run_id: IdSchema.nullable(),
  created_at: TimestampSchema,
})
export const PluginSettingsSchema = z.strictObject({
  lifecycle: LifecycleSchema,
  protocol_major: z.literal(1),
  version: VersionSchema,
  actor: ActorSchema,
  updated_at: TimestampSchema,
})
export const EventSchema = z.strictObject({
  id: z.string().regex(/^[0-9]+$/),
  task_id: IdSchema,
  kind: z.enum([
    'task_created',
    'command_accepted',
    'command_rejected',
    'task_changed',
    'run_changed',
    'resource_changed',
    'work_item_changed',
    'submission_changed',
    'input_added',
    'resolution_recorded',
  ]),
  actor: ActorSchema,
  payload: z.record(z.string(), z.json()),
  dedupe_key: IdSchema,
  created_at: TimestampSchema,
})
export const CommandRecordSchema = z.strictObject({
  scope_key: IdSchema,
  request_id: IdSchema,
  payload_hash: IdSchema,
  actor: ActorSchema,
  status: z.enum(['pending', 'accepted', 'rejected']),
  response: z.json().nullable(),
  created_at: TimestampSchema,
  completed_at: TimestampSchema.nullable(),
})
export type Task = z.infer<typeof TaskSchema>
export type WorkItem = z.infer<typeof WorkItemSchema>
export type Run = z.infer<typeof RunSchema>
export type Resource = z.infer<typeof ResourceSchema>
export type Artifact = z.infer<typeof ArtifactSchema>
export type Submission = z.infer<typeof SubmissionSchema>
export type Event = z.infer<typeof EventSchema>
export type Actor = z.infer<typeof ActorSchema>
export type Evidence = z.infer<typeof EvidenceSchema>
export type RunRef = z.infer<typeof RunRefSchema>
export type SessionBinding = z.infer<typeof SessionBindingSchema>
export type PluginSettings = z.infer<typeof PluginSettingsSchema>
export type CommandRecord = z.infer<typeof CommandRecordSchema>
export type TaskStatus = z.infer<typeof TaskStatusSchema>
export type Priority = z.infer<typeof PrioritySchema>
export type Lifecycle = z.infer<typeof LifecycleSchema>
