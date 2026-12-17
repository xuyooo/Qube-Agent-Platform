import { McpSessionContextSchema } from '../../../internal/types/plugin-extensions.js'
import { CommandError, agentTask } from './authz.js'
import type { ListAssignees } from './context.js'
import { type Deliveries, readFileInput } from './deliveries.js'
import type { AgentCommands, McpScopeRegistration, McpSessionContext, Repos } from './ports.js'
import { type createMemberTools, registerMemberPlanningTools } from './tools-members.js'
import { type TeamworkToolServer, registerTeamworkTools } from './tools.js'

export function createTeamworkScope({
  repos,
  commands,
  members,
  deliveries,
  listAssignees,
}: {
  repos: Repos
  commands: AgentCommands
  deliveries?: Deliveries
  members?: ReturnType<typeof createMemberTools>
  listAssignees?: ListAssignees
}): McpScopeRegistration<TeamworkToolServer> {
  async function roleFor(raw: McpSessionContext): Promise<'coordinator' | 'member' | null> {
    const parsed = McpSessionContextSchema.safeParse(raw)
    if (!parsed.success || parsed.data.ownership.turn_owner !== 'orchestrator') return null
    const context = parsed.data
    return repos.withTx(async (tx) => {
      const binding = await repos.getSession(tx, context.session_id)
      if (!binding?.current_run_id) return null
      const run = await repos.getRun(tx, binding.current_run_id)
      if (!run || (run.kind === 'member' && !members)) return null
      try {
        const state = await agentTask(
          repos,
          tx,
          context,
          {
            task_id: binding.task_id,
            run_id: run.id,
            session_id: context.session_id,
            dispatch_epoch: run.dispatch_epoch,
          },
          run.kind,
        )
        return state.run.kind
      } catch (error) {
        if (error instanceof CommandError) return null
        throw error
      }
    })
  }
  return {
    name: 'teamwork',
    async matches(context) {
      return (await roleFor(context)) !== null
    },
    async registerTools(server, context) {
      const role = await roleFor(context)
      if (!role) throw new Error('Authenticated Teamwork turn required')
      registerTeamworkTools(server, { repos, commands, context, listAssignees }, role)
      if (deliveries)
        server.registerTool(
          'read_artifact',
          {
            description:
              'Read a verified file from a current member submission or an accepted direct dependency. Use next_offset for subsequent base64 chunks.',
            inputSchema: readFileInput.shape,
          },
          async (raw) => ({
            content: [
              { type: 'text', text: JSON.stringify(await deliveries.forAgent(context, raw)) },
            ],
          }),
        )
      if (role === 'coordinator' && members) registerMemberPlanningTools(server, context, members)
    },
  }
}
