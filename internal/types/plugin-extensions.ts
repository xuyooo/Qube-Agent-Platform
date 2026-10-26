import { z } from 'zod'
import { SessionTurnOwnerSchema } from './managed-session.js'

/** Populated by server authentication, never parsed from an untrusted request body. */
export const AuthenticatedPrincipalSchema = z.strictObject({
  id: z.string().min(1),
  role: z.enum(['user', 'admin', 'service']),
})
export type AuthenticatedPrincipal = z.infer<typeof AuthenticatedPrincipalSchema>
export const PluginGuardInputSchema = z.strictObject({
  principal: AuthenticatedPrincipalSchema,
  plugin_id: z.string().min(1),
  operation: z.enum(['disable', 'uninstall']),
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
export interface PluginGuard {
  check(input: PluginGuardInput): Promise<PluginGuardOutcome>
}
/** Duplicate IDs throw. Missing guard returns null. A thrown check fails closed.
 * This registry is not a lock: the guard's domain transaction owns concurrency.
 */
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
