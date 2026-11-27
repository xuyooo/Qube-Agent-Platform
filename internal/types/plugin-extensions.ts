import { z } from 'zod'
import type { NativeQuestion } from './native-execution.js'
import { SessionTurnOwnerSchema } from './managed-session.js'

/** Read-only host surface. The plugin owns any domain identity for responses. */
export interface HostSessionViewProps {
  workspace_id: string
  session_id: string
  read_only: true
  agent_type?: string
  messages: { id: string; role: 'user' | 'assistant'; content: string; created_at: string }[]
  question?: NativeQuestion | null
  onRespond(questionRequestId: string, answers: Record<string, string>): Promise<void>
}

/** Populated by server authentication, never parsed from an untrusted request body. */
export const AuthenticatedPrincipalSchema = z.strictObject({
  id: z.string().min(1),
  role: z.enum(['user', 'admin', 'service']),
})
export type AuthenticatedPrincipal = z.infer<typeof AuthenticatedPrincipalSchema>
export const PluginGuardInputSchema = z.strictObject({
  principal: AuthenticatedPrincipalSchema,
  plugin_id: z.string().min(1),
  operation: z.enum(['upsert', 'enable', 'disable', 'uninstall']),
})
export type PluginGuardInput = z.infer<typeof PluginGuardInputSchema>
export const PluginGuardOutcomeSchema = z.discriminatedUnion('allowed', [
  z.strictObject({ allowed: z.literal(true) }),
  z.strictObject({
    allowed: z.literal(false),
    code: z.string().min(1),
    message: z.string().min(1),
  }),
])
export type PluginGuardOutcome = z.infer<typeof PluginGuardOutcomeSchema>
/** The callback uses the guard's transaction and must only write the installation row. */
export interface PluginMutationTransaction {
  executeSql(sql: string, parameters: unknown[]): Promise<number>
}
export type PluginMutation = (tx: PluginMutationTransaction) => Promise<boolean>
export interface PluginGuard {
  mutate(input: PluginGuardInput, mutation: PluginMutation): Promise<PluginGuardOutcome>
}
/** Duplicate IDs throw. The registered guard owns the domain transaction. */
export interface PluginGuardRegistry {
  register(pluginId: string, guard: PluginGuard): void
  get(pluginId: string): PluginGuard | null
  unregister(pluginId: string): void
}
export const McpSessionContextSchema = z.strictObject({
  principal: AuthenticatedPrincipalSchema,
  workspace_id: z.string().min(1),
  session_id: z.string().min(1),
  ownership: SessionTurnOwnerSchema,
  execution_id: z.string().min(1).nullable(),
})
export type McpSessionContext = z.infer<typeof McpSessionContextSchema>
/** TServer is the host's existing McpServer (or F1's recording server).
 * Resolver reads authenticated context. Tool registration must not add generic
 * call_agent/get_agent_result for an orchestrator-owned session.
 */
export interface McpScopeRegistration<TServer> {
  name: string
  matches(context: McpSessionContext): Promise<boolean>
  registerTools(server: TServer, context: McpSessionContext): Promise<void>
}
/** Duplicate names and multiple matching scopes throw; resolver errors fail closed.
 * No match returns null. The host still enforces generic Session ownership.
 */
export interface McpScopeRegistry<TServer> {
  register(scope: McpScopeRegistration<TServer>): void
  get(name: string): McpScopeRegistration<TServer> | null
  unregister(name: string): void
  resolve(context: McpSessionContext): Promise<McpScopeRegistration<TServer> | null>
}
export const pluginExtensionJsonSchemas = {
  principal: z.toJSONSchema(AuthenticatedPrincipalSchema),
  guardInput: z.toJSONSchema(PluginGuardInputSchema),
  guardOutcome: z.toJSONSchema(PluginGuardOutcomeSchema),
  sessionContext: z.toJSONSchema(McpSessionContextSchema),
}
