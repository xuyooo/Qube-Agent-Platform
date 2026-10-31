import { McpSessionContextSchema } from '../../../internal/types/plugin-extensions.js'
import { agentTask, CommandError } from './authz.js'
import type { AgentCommands, McpScopeRegistration, McpSessionContext, Repos } from './ports.js'
import { registerTeamworkTools, type TeamworkToolServer } from './tools.js'

export function createTeamworkScope({ repos, commands }: { repos: Repos; commands: AgentCommands }): McpScopeRegistration<TeamworkToolServer> {
  async function matches(raw: McpSessionContext): Promise<boolean> {
    const parsed = McpSessionContextSchema.safeParse(raw)
    if (!parsed.success || parsed.data.ownership.turn_owner !== 'orchestrator') return false
    const context = parsed.data
    return repos.withTx(async tx => {
      const binding = await repos.getSession(tx, context.session_id)
      if (!binding?.current_run_id) return false
      const run = await repos.getRun(tx, binding.current_run_id)
      if (!run) return false
      try {
        const state = await agentTask(repos, tx, context, { task_id: binding.task_id, run_id: run.id, session_id: context.session_id, dispatch_epoch: run.dispatch_epoch })
        return Boolean(state.run)
      } catch (error) {
        if (error instanceof CommandError) return false
        throw error
      }
    })
  }
  return {
    name: 'teamwork',
    matches,
    async registerTools(server, context) {
      if (!(await matches(context))) throw new Error('Authenticated Teamwork turn required')
      registerTeamworkTools(server, { repos, commands, context })
    },
  }
}

