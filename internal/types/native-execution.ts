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
export const RuntimeQuestionPendingSchema = z.strictObject({ pending: z.boolean() })
export const RuntimeQuestionAcceptedSchema = z.strictObject({ accepted: z.boolean() })
export const RUNTIME_QUESTION_ROUTE = '/executions/:key/question' as const
