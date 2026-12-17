import { z } from 'zod'
import { RuntimeInterruptInputSchema } from './managed-execution.js'

/** Private Core-to-Runtime operations, bound to the exact pending prompt. */
export const RuntimeQuestionTargetSchema = RuntimeInterruptInputSchema.extend({
  workspace_id: z.string().min(1),
  session_id: z.string().min(1),
})
export type RuntimeQuestionTarget = z.infer<typeof RuntimeQuestionTargetSchema>

export const RuntimeQuestionReplySchema = RuntimeQuestionTargetSchema.extend({
  response_id: z.string().min(1),
  answers: z.record(z.string(), z.string()),
})
export const NativeQuestionSchema = z.strictObject({
  requestId: z.string().min(1),
  questions: z.array(z.object({
    question: z.string().min(1),
    header: z.string(),
    multiSelect: z.boolean(),
    options: z.array(z.object({ label: z.string(), description: z.string() })),
  })).min(1),
})
export type NativeQuestion = z.infer<typeof NativeQuestionSchema>

export const RuntimeQuestionLookupSchema = RuntimeQuestionTargetSchema.partial({ request_id: true })
export type RuntimeQuestionLookup = z.infer<typeof RuntimeQuestionLookupSchema>
export const RuntimeQuestionPendingSchema = z.discriminatedUnion('pending', [
  z.strictObject({ pending: z.literal(false) }),
  z.strictObject({ pending: z.literal(true), question: NativeQuestionSchema }),
])
export type RuntimeQuestionPending = z.infer<typeof RuntimeQuestionPendingSchema>
export const RuntimeQuestionAcceptedSchema = z.strictObject({ accepted: z.boolean() })
export const RUNTIME_QUESTION_ROUTE = '/executions/:key/question' as const
