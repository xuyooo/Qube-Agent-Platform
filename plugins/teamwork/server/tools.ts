import type { z } from 'zod'
import * as C from '../contracts/index.js'
import { agentTask, fail } from './authz.js'
import { type ListAssignees, createContextBuilder, submissionDigest } from './context.js'
import type { AgentCommands, McpSessionContext, Repos } from './ports.js'
import { resourceRoot } from './resources/storage.js'
import { allPages } from './state-machine.js'

/** Structural subset of the existing MCP SDK registerTool API; no production registry. */
export interface TeamworkToolServer {
  registerTool(
    name: string,
    config: { description: string; inputSchema: z.ZodRawShape },
    callback: (args: unknown) => Promise<{ content: { type: 'text'; text: string }[] }>,
  ): unknown
}
export function createTeamworkTools({
  repos,
  commands,
  context,
  listAssignees,
}: {
  repos: Repos
  commands: AgentCommands
  context: McpSessionContext
  listAssignees?: ListAssignees
}) {
  const builder = createContextBuilder({ repos, context, listAssignees })
  async function validateManifest(input: C.ReportInput) {
    await repos.withTx(async (tx) => {
      const { task, run, submitted } = await agentTask(repos, tx, context, input.run_ref, 'either')
      // T1 alone decides whether this exact post-submit request may replay.
      if (submitted) return
      const resources = (await repos.resources(tx, task.id)).filter(
        (r) => !r.replaced_by && r.state !== 'orphan' && r.workspace_id === context.workspace_id,
      )
      const resource = resources[0]
      if (
        resources.length !== 1 ||
        !resource.external_id ||
        resource.workspace_id !== context.workspace_id ||
        resource.type !== 'mount'
      )
        fail('invalid_transition', 'Resource binding unavailable')
      const artifacts = (await allPages((q) => repos.artifacts(tx, task.id, q))).filter((a) =>
        input.result.artifact_ids.includes(a.id),
      )
      if (
        input.result.run_id !== run.id ||
        new Set(input.result.artifact_ids).size !== input.result.artifact_ids.length ||
        artifacts.length !== input.result.artifact_ids.length ||
        artifacts.some((a) => a.run_id !== run.id || a.work_item_id !== run.work_item_id)
      )
        fail('invalid_transition', 'Manifest artifacts do not match this run')
      const digest = submissionDigest(
        {
          owner_id: task.owner_id,
          task_id: task.id,
          resource_id: resource.id,
          workspace_id: resource.workspace_id,
          external_id: resource.external_id,
          path: resourceRoot(task.owner_id, task.id),
        },
        input.result,
        artifacts,
      )
      if (digest !== input.result.digest)
        fail('invalid_input', 'Submission manifest digest mismatch')
    })
  }
  return {
    get_context(raw: unknown) {
      const input = C.GetContextInputSchema.parse(raw)
      return builder.build({ ...input, actor: { kind: 'agent', id: context.session_id } })
    },
    async report(raw: unknown) {
      const input = C.ReportInputSchema.parse(raw)
      await validateManifest(input)
      return commands.report(context, input)
    },
    async submit_review(raw: unknown) {
      const input = C.SubmitReviewInputSchema.parse(raw)
      await validateManifest(input)
      return commands.submitReview(context, input)
    },
    register_artifact(raw: unknown) {
      return commands.registerArtifact(context, C.RegisterArtifactInputSchema.parse(raw))
    },
  }
}
export function registerTeamworkTools(
  server: TeamworkToolServer,
  deps: Parameters<typeof createTeamworkTools>[0],
  role: 'coordinator' | 'member' = 'coordinator',
): void {
  const handlers = createTeamworkTools(deps)
  const definitions = {
    get_context: {
      schema: C.GetContextInputSchema,
      description: 'Read the frozen task context for this authenticated turn.',
    },
    report: {
      schema: C.ReportInputSchema,
      description: 'Record an immutable final result; does not request review.',
    },
    submit_review: {
      schema: C.SubmitReviewInputSchema,
      description: 'Request review of the final result; finish the turn normally afterward.',
    },
    register_artifact: {
      schema: C.RegisterArtifactInputSchema,
      description:
        'Register file metadata under this run output directory. This is not byte verification.',
    },
  }
  for (const name of Object.keys(definitions) as (keyof typeof definitions)[]) {
    if (role === 'member' && name === 'submit_review') continue
    const definition = definitions[name]
    server.registerTool(
      name,
      { description: definition.description, inputSchema: definition.schema.shape },
      async (raw) => ({
        content: [{ type: 'text', text: JSON.stringify(await handlers[name](raw)) }],
      }),
    )
  }
}
