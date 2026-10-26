import { z } from 'zod'
import { ExecutionCallerSchema, ExecutionOwnerSchema } from './managed-execution.js'

const id = z.string().min(1)

export const SessionTurnOwnerSchema = z.discriminatedUnion('turn_owner', [
  z.strictObject({ turn_owner: z.literal('chat') }),
  z.strictObject({ turn_owner: z.literal('orchestrator'), owner: ExecutionOwnerSchema }),
])
export type SessionTurnOwner = z.infer<typeof SessionTurnOwnerSchema>

/** Persist this binding before accepting any executable turn. */
export const ManagedSessionBindingSchema = z.strictObject({
  session_id: id,
  workspace_id: id,
  turn_owner: z.literal('orchestrator'),
  owner: ExecutionOwnerSchema,
  execution_id: id.nullable(),
  created_at: z.iso.datetime({ offset: true }),
})
export type ManagedSessionBinding = z.infer<typeof ManagedSessionBindingSchema>
export const ExecutionAdmissionIdentitySchema = z.strictObject({
  execution_id: id,
  dispatch_key: id,
  owner: ExecutionOwnerSchema,
})
export type ExecutionAdmissionIdentity = z.infer<typeof ExecutionAdmissionIdentitySchema>

/** The source is audit information; it never grants ownership or admission. */
export const ExecutionAdmissionInputSchema = z.strictObject({
  session_id: id,
  workspace_id: id,
  caller: ExecutionCallerSchema,
  source: z.enum([
    'chat',
    'call_agent',
    'agent_call_delivery',
    'pending_message',
    'scheduler',
    'connector',
    'managed_execution',
    'native_response',
  ]),
  operation: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('ordinary_turn') }),
    z.strictObject({ kind: z.literal('managed_turn'), identity: ExecutionAdmissionIdentitySchema }),
    z.strictObject({
      kind: z.literal('respond'),
      identity: ExecutionAdmissionIdentitySchema,
      request_id: id,
    }),
  ]),
})
export type ExecutionAdmissionInput = z.infer<typeof ExecutionAdmissionInputSchema>
export const ExecutionAdmissionOutcomeSchema = z.discriminatedUnion('allowed', [
  z.strictObject({ allowed: z.literal(true), session_id: id, execution_id: id.nullable() }),
  z.strictObject({
    allowed: z.literal(false),
    reason: z.enum([
      'not_found',
      'session_owned',
      'execution_mismatch',
      'execution_terminal',
      'request_mismatch',
    ]),
  }),
])
export type ExecutionAdmissionOutcome = z.infer<typeof ExecutionAdmissionOutcomeSchema>

export const managedSessionJsonSchemas = {
  owner: z.toJSONSchema(SessionTurnOwnerSchema),
  binding: z.toJSONSchema(ManagedSessionBindingSchema),
  admission: z.toJSONSchema(ExecutionAdmissionInputSchema),
  outcome: z.toJSONSchema(ExecutionAdmissionOutcomeSchema),
}
