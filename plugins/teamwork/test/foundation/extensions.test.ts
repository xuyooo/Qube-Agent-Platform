import { expect, it } from 'vitest'
import {
  McpSessionContextSchema,
  PluginGuardInputSchema,
  PluginGuardOutcomeSchema,
  pluginExtensionJsonSchemas,
} from '../../../../internal/types/plugin-extensions.js'

it('requires authenticated principal and explicit management operation', () => {
  expect(
    PluginGuardInputSchema.safeParse({ plugin_id: 'teamwork', operation: 'disable' }).success,
  ).toBe(false)
  expect(
    PluginGuardInputSchema.safeParse({
      principal: { id: 'admin', role: 'admin' },
      plugin_id: 'teamwork',
      operation: 'uninstall',
    }).success,
  ).toBe(true)
  expect(PluginGuardOutcomeSchema.safeParse({ allowed: false }).success).toBe(false)
  expect(pluginExtensionJsonSchemas.guardInput.required).toContain('principal')
})
it('rejects domain data and missing ownership in generic MCP context', () => {
  const context = {
    principal: { id: 'user', role: 'user' },
    workspace_id: 'w',
    session_id: 's',
    ownership: { turn_owner: 'chat' },
    execution_id: null,
  }
  expect(McpSessionContextSchema.safeParse(context).success).toBe(true)
  expect(McpSessionContextSchema.safeParse({ ...context, task_id: 't' }).success).toBe(false)
  expect(
    McpSessionContextSchema.safeParse({ ...context, ownership: { turn_owner: 'orchestrator' } })
      .success,
  ).toBe(false)
})
