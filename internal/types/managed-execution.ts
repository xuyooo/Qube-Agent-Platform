import { z } from 'zod'

const id = z.string().min(1)
const timestamp = z.iso.datetime({ offset: true })
const seq = z.number().int().nonnegative()

export const ExecutionStatusSchema = z.enum([
  'queued',
  'starting',
  'running',
  'waiting_input',
  'succeeded',
  'failed',
  'interrupted',
  'unknown',
])
export type ExecutionStatus = z.infer<typeof ExecutionStatusSchema>
export const ACTIVE_EXECUTION_STATUSES = [
  'queued',
  'starting',
  'running',
  'waiting_input',
  'unknown',
] as const
export const TERMINAL_EXECUTION_STATUSES = ['succeeded', 'failed', 'interrupted'] as const
export const ExecutionOwnerSchema = z.strictObject({
  owner_ref: id,
  owner_id: id,
})
export type ExecutionOwner = z.infer<typeof ExecutionOwnerSchema>
export const ExecutionCallerSchema = z.strictObject({
  actor_id: id,
  service_id: id,
})
export type ExecutionCaller = z.infer<typeof ExecutionCallerSchema>
export const ExecutionFailureSchema = z.strictObject({
  code: id,
  message: z.string(),
  retryable: z.boolean(),
  // Only this evidence permits automatic retry, regardless of retryable.
  definitely_not_sent: z.boolean(),
})
export type ExecutionFailure = z.infer<typeof ExecutionFailureSchema>
export const ExecutionResolutionSchema = z.strictObject({
  request_id: id,
  actor_id: id,
  outcome: z.enum(['succeeded', 'failed', 'interrupted']),
  evidence: z.string().min(1),
  resolved_at: timestamp,
})
export type ExecutionResolution = z.infer<typeof ExecutionResolutionSchema>
export const ExecutionUsageSchema = z.strictObject({
  input_tokens: seq,
  output_tokens: seq,
})
export const ManagedExecutionSchema = z.strictObject({
  id,
  dispatch_key: id,
  workspace_id: id,
  runtime_instance_id: id.nullable(),
  session_id: id.nullable(),
  owner: ExecutionOwnerSchema,
  status: ExecutionStatusSchema,
  send_state: z.enum(['not_sent', 'sending', 'accepted', 'fenced', 'unknown']),
  last_seq: seq,
  failure: ExecutionFailureSchema.nullable(),
  resolution: ExecutionResolutionSchema.nullable(),
  result: z.string().nullable(),
  usage: ExecutionUsageSchema.nullable(),
  created_at: timestamp,
  started_at: timestamp.nullable(),
  ended_at: timestamp.nullable(),
  last_event_at: timestamp.nullable(),
})
export type ManagedExecution = z.infer<typeof ManagedExecutionSchema>

/** Caller/owner are populated by the authenticated server, never trusted HTTP fields. */
const executionInputFields = {
  dispatch_key: id,
  expected_runtime_instance_id: id,
  workspace_id: id,
  session_id: id.optional(),
  prompt: z.string().min(1),
  caller: ExecutionCallerSchema,
  owner: ExecutionOwnerSchema,
}
/** Durable identity registration only: never sends a Runtime turn. */
export const PrepareExecutionInputSchema = z.strictObject(executionInputFields)
export type PrepareExecutionInput = z.infer<typeof PrepareExecutionInputSchema>
export const PreparedExecutionSchema = ManagedExecutionSchema.extend({
  runtime_instance_id: id,
  session_id: id,
})
export type PreparedExecution = z.infer<typeof PreparedExecutionSchema>
/** Requires the ID and identical frozen input returned/registered by prepare. */
export const DispatchExecutionInputSchema = z.strictObject({
  ...executionInputFields,
  execution_id: id,
})
export type DispatchExecutionInput = z.infer<typeof DispatchExecutionInputSchema>
export const GetExecutionInputSchema = z.strictObject({
  execution_id: id,
  owner: ExecutionOwnerSchema,
})
export type GetExecutionInput = z.infer<typeof GetExecutionInputSchema>
export const InterruptExecutionInputSchema = GetExecutionInputSchema.extend({
  request_id: id,
  expected_runtime_instance_id: id,
  dispatch_key: id,
  reason: z.string().min(1),
})
export type InterruptExecutionInput = z.infer<typeof InterruptExecutionInputSchema>
export const InterruptExecutionOutcomeSchema = z.strictObject({
  outcome: z.enum(['interrupted', 'delivered', 'execution_mismatch', 'ended', 'fenced', 'unknown']),
  execution: ManagedExecutionSchema,
})
export type InterruptExecutionOutcome = z.infer<typeof InterruptExecutionOutcomeSchema>
export const ResolveExecutionInputSchema = GetExecutionInputSchema.extend({
  expected_seq: seq,
  resolution: ExecutionResolutionSchema,
})
export type ResolveExecutionInput = z.infer<typeof ResolveExecutionInputSchema>
export const RespondExecutionInputSchema = GetExecutionInputSchema.extend({
  session_id: id,
  request_id: id,
  response_id: id,
  answer: z.string(),
})
export type RespondExecutionInput = z.infer<typeof RespondExecutionInputSchema>
export const ExecutionSubscriptionInputSchema = GetExecutionInputSchema.extend({
  after_seq: seq,
})
export type ExecutionSubscriptionInput = z.infer<typeof ExecutionSubscriptionInputSchema>
export type ExecutionFactListener = (execution: ManagedExecution) => void

/** All operations authorize owner before looking up or replaying a key. */
export interface ExecutionPort {
  /** Replay returns current facts, never resets a fence/terminal state or claims a turn. */
  prepare(input: PrepareExecutionInput): Promise<PreparedExecution>
  dispatch(input: DispatchExecutionInput): Promise<ManagedExecution>
  get(input: GetExecutionInput): Promise<ManagedExecution | null>
  interrupt(input: InterruptExecutionInput): Promise<InterruptExecutionOutcome>
  resolve(input: ResolveExecutionInput): Promise<ManagedExecution>
  respond(input: RespondExecutionInput): Promise<ManagedExecution>
  subscribe(input: ExecutionSubscriptionInput, listener: ExecutionFactListener): Promise<() => void>
}

export const RuntimeKindSchema = z.enum(['claude-code', 'codex', 'goose', 'dsh'])
export const ManagedRuntimeCapabilitiesSchema = z.strictObject({
  runtime: RuntimeKindSchema,
  runtime_instance_id: id,
  protocol_major: z.literal(1),
  dispatch_deduplication: z.boolean(),
  execution_lookup: z.boolean(),
  atomic_fence: z.boolean(),
  targeted_interrupt: z.boolean(),
})
export type ManagedRuntimeCapabilities = z.infer<typeof ManagedRuntimeCapabilitiesSchema>
export const RuntimeExecutionFactSchema = z.strictObject({
  execution_id: id,
  dispatch_key: id,
  runtime_instance_id: id,
  session_id: id,
  status: ExecutionStatusSchema,
  seq,
  result: z.string().nullable(),
  failure: ExecutionFailureSchema.nullable(),
  usage: ExecutionUsageSchema.nullable(),
  started_at: timestamp.nullable(),
  ended_at: timestamp.nullable(),
  last_event_at: timestamp,
})
export type RuntimeExecutionFact = z.infer<typeof RuntimeExecutionFactSchema>
// Independent wire schema: Core prepare/dispatch admission does not change Runtime HTTP.
export const RuntimeDispatchInputSchema = z.strictObject({
  dispatch_key: id,
  expected_runtime_instance_id: id,
  workspace_id: id,
  session_id: id.optional(),
  prompt: z.string().min(1),
  caller: ExecutionCallerSchema,
  owner: ExecutionOwnerSchema,
  execution_id: id,
})
export type RuntimeDispatchInput = z.infer<typeof RuntimeDispatchInputSchema>
export const RuntimeTargetSchema = z.strictObject({
  dispatch_key: id,
  expected_runtime_instance_id: id,
})
export type RuntimeTarget = z.infer<typeof RuntimeTargetSchema>
export const RuntimeLookupOutcomeSchema = z.discriminatedUnion('outcome', [
  z.strictObject({
    outcome: z.literal('found'),
    execution: RuntimeExecutionFactSchema,
  }),
  // A 404 never permits retry: the runtime may have lost its registry.
  z.strictObject({
    outcome: z.literal('not_found'),
    authoritative: z.literal(false),
  }),
])
export type RuntimeLookupOutcome = z.infer<typeof RuntimeLookupOutcomeSchema>
export const RuntimeFenceOutcomeSchema = z.discriminatedUnion('outcome', [
  z.strictObject({
    outcome: z.literal('fenced'),
    dispatch_key: id,
    runtime_instance_id: id,
  }),
  z.strictObject({
    outcome: z.literal('accepted'),
    execution: RuntimeExecutionFactSchema,
  }),
  z.strictObject({
    outcome: z.literal('not_authoritative'),
    reason: z.string().min(1),
  }),
])
export type RuntimeFenceOutcome = z.infer<typeof RuntimeFenceOutcomeSchema>
export const RuntimeInterruptInputSchema = RuntimeTargetSchema.extend({
  execution_id: id,
  request_id: id,
})
export type RuntimeInterruptInput = z.infer<typeof RuntimeInterruptInputSchema>
export const RuntimeInterruptOutcomeSchema = z.discriminatedUnion('outcome', [
  z.strictObject({
    outcome: z.literal('interrupted'),
    execution: RuntimeExecutionFactSchema.extend({
      status: z.literal('interrupted'),
    }),
  }),
  z.strictObject({
    outcome: z.literal('delivered'),
    execution: RuntimeExecutionFactSchema,
  }),
  z.strictObject({
    outcome: z.literal('ended'),
    execution: RuntimeExecutionFactSchema.extend({
      status: z.enum(TERMINAL_EXECUTION_STATUSES),
    }),
  }),
  z.strictObject({ outcome: z.literal('execution_mismatch') }),
  z.strictObject({ outcome: z.literal('fenced') }),
  z.strictObject({ outcome: z.literal('unknown') }),
])
export type RuntimeInterruptOutcome = z.infer<typeof RuntimeInterruptOutcomeSchema>
export const ManagedExecutionErrorSchema = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal(400),
    code: z.literal('invalid_request'),
    message: z.string(),
  }),
  z.strictObject({
    status: z.literal(404),
    code: z.literal('not_found'),
    message: z.string(),
  }),
  z.strictObject({
    status: z.literal(409),
    code: z.enum(['dispatch_conflict', 'execution_conflict', 'session_owned', 'request_conflict']),
    message: z.string(),
  }),
  z.strictObject({
    status: z.literal(412),
    code: z.literal('runtime_instance_mismatch'),
    message: z.string(),
  }),
  z.strictObject({
    status: z.literal(426),
    code: z.literal('protocol_mismatch'),
    message: z.string(),
  }),
  z.strictObject({
    status: z.literal(503),
    code: z.enum(['runtime_unavailable', 'capability_unavailable']),
    message: z.string(),
  }),
])
export type ManagedExecutionError = z.infer<typeof ManagedExecutionErrorSchema>

/** Every runtime and the F1 HTTP fake implement these same operations.
 * The transport authenticates all routes; instance mismatch is HTTP 412 before
 * any side effect. Duplicate dispatch keys return the original fact (200).
 */
export interface ManagedRuntimePort {
  capabilities(): Promise<ManagedRuntimeCapabilities>
  dispatch(input: RuntimeDispatchInput): Promise<RuntimeExecutionFact>
  lookup(input: RuntimeTarget): Promise<RuntimeLookupOutcome>
  fence(input: RuntimeTarget): Promise<RuntimeFenceOutcome>
  interrupt(input: RuntimeInterruptInput): Promise<RuntimeInterruptOutcome>
}
export const MANAGED_RUNTIME_ROUTES = {
  capabilities: { method: 'GET', path: '/executions/capabilities' },
  dispatch: { method: 'POST', path: '/chat' },
  lookup: { method: 'GET', path: '/executions/:key' },
  fence: { method: 'POST', path: '/executions/:key/fence' },
  interrupt: { method: 'POST', path: '/executions/:key/interrupt' },
} as const

/** Shared wire schema for every runtime; fence uses POST /executions/:key/fence. */
export const managedExecutionJsonSchemas = {
  execution: z.toJSONSchema(ManagedExecutionSchema),
  prepare: z.toJSONSchema(PrepareExecutionInputSchema),
  prepared: z.toJSONSchema(PreparedExecutionSchema),
  dispatch: z.toJSONSchema(DispatchExecutionInputSchema),
  runtimeChat: z.toJSONSchema(RuntimeDispatchInputSchema),
  runtimeFact: z.toJSONSchema(RuntimeExecutionFactSchema),
  runtimeTarget: z.toJSONSchema(RuntimeTargetSchema),
  runtimeLookup: z.toJSONSchema(RuntimeLookupOutcomeSchema),
  runtimeFence: z.toJSONSchema(RuntimeFenceOutcomeSchema),
  runtimeInterrupt: z.toJSONSchema(RuntimeInterruptInputSchema),
  runtimeInterruptOutcome: z.toJSONSchema(RuntimeInterruptOutcomeSchema),
  interrupt: z.toJSONSchema(InterruptExecutionInputSchema),
  interruptOutcome: z.toJSONSchema(InterruptExecutionOutcomeSchema),
  resolve: z.toJSONSchema(ResolveExecutionInputSchema),
  respond: z.toJSONSchema(RespondExecutionInputSchema),
  capabilities: z.toJSONSchema(ManagedRuntimeCapabilitiesSchema),
  error: z.toJSONSchema(ManagedExecutionErrorSchema),
}
