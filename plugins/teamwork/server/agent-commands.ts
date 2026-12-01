import { createHash, randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { McpSessionContext } from '../../../internal/types/plugin-extensions.js'
import * as C from '../contracts/index.js'
import { agentTask, checkVersion, fail } from './authz.js'
import { canonical } from './commands.js'
import type { AgentCommands, Clock, QueuePort, Repos } from './ports.js'
import { resourceRoot, resourceRunPath } from './resources/storage.js'

/** Internal composition point. Consumers use createStateMachine(...).agentCommands.
 * The private submit transition is never handed to a tool or exposed as a bypass.
 */
export function createAgentCommands(
  deps: { repos: Repos; queue: QueuePort; clock: Clock },
  submit: (
    tx: C.Tx,
    task: C.Task,
    command: Extract<C.TaskCommand, { command: 'submit_review' }>,
    actor: C.Actor,
  ) => Promise<C.CommandResponse>,
): AgentCommands {
  const { repos, queue, clock } = deps
  async function pages<T>(read: (query: C.PageQuery) => Promise<C.Page<T>>) {
    const rows: T[] = []
    let cursor: string | undefined
    do {
      const page = await read({ limit: 100, cursor })
      rows.push(...page.items)
      cursor = page.next_cursor ?? undefined
    } while (cursor)
    return rows
  }
  async function write(
    context: McpSessionContext,
    operation: 'report' | 'submit_review' | 'register_artifact',
    input: C.ReportInput | C.RegisterArtifactInput,
  ): Promise<C.CommandResponse | C.RegisterArtifactOutcome> {
    return repos.withTx(async (tx) => {
      const { task, run, submitted, actor } = await agentTask(
        repos,
        tx,
        context,
        input.run_ref,
        operation === 'submit_review' ? 'coordinator' : 'either',
      )
      // A post-submit epoch is only a replay candidate. No new write may use it.
      if (submitted && operation !== 'submit_review')
        fail('invalid_transition', 'Submission has frozen this turn')
      const scope = `task:${task.id}`
      const hash = createHash('sha256').update(canonical({ operation, input })).digest('hex')
      const old = await repos.getCommand(tx, scope, input.request_id)
      if (old) {
        if (old.payload_hash !== hash || !isDeepStrictEqual(old.actor, actor))
          fail('idempotency_conflict', 'Request identity has a different payload or actor')
        if (old.status !== 'accepted' || !old.response)
          fail('idempotency_conflict', 'Request has no committed response')
        const response =
          operation === 'register_artifact'
            ? C.RegisterArtifactOutcomeSchema.parse(old.response)
            : C.CommandResponseSchema.parse(old.response)
        if (
          submitted &&
          (response.version !== input.expected_version + 1 ||
            response.version > task.version ||
            !('result' in input) ||
            !isDeepStrictEqual(run.result, input.result))
        )
          fail('invalid_transition', 'Submission replay no longer matches')
        return response
      }
      if (submitted) fail('invalid_transition', 'Only the original submission may be replayed')
      checkVersion(task, input.expected_version)
      const now = clock.now().toISOString()
      const record: C.CommandRecord = {
        scope_key: scope,
        request_id: input.request_id,
        payload_hash: hash,
        actor,
        status: 'pending',
        response: null,
        created_at: now,
        completed_at: null,
      }
      if (!(await repos.claimCommand(tx, record)))
        fail('idempotency_conflict', 'Request already claimed')
      if ('result' in input) {
        const artifacts = await pages((query) => repos.artifacts(tx, task.id, query))
        if (
          new Set(input.result.artifact_ids).size !== input.result.artifact_ids.length ||
          input.result.artifact_ids.some(
            (id) =>
              !artifacts.some(
                (a) => a.id === id && a.run_id === run.id && a.work_item_id === run.work_item_id,
              ),
          )
        )
          fail('invalid_transition', 'Artifact is not registered to this run')
      }
      let response: C.CommandResponse | C.RegisterArtifactOutcome
      if (operation === 'submit_review' && 'result' in input) {
        if (input.result.run_id !== run.id)
          fail('invalid_transition', 'Result belongs to another run')
        response = await submit(
          tx,
          task,
          {
            command: 'submit_review',
            request_id: input.request_id,
            expected_version: input.expected_version,
            submission: input.result,
          },
          actor,
        )
      } else {
        let artifact: C.Artifact | undefined
        if (operation === 'report' && 'result' in input) {
          if (
            input.result.run_id !== run.id ||
            (run.result && !isDeepStrictEqual(run.result, input.result))
          )
            fail('invalid_transition', 'Run result identity changed')
          if (!(await repos.saveRun(tx, { ...run, result: input.result }, run.applied_exec_seq)))
            fail('version_conflict', 'Run changed')
        } else if (operation === 'register_artifact' && 'relative_path' in input) {
          if (run.result) fail('invalid_transition', 'Reported manifest is immutable')
          const resources = (await repos.resources(tx, task.id)).filter(
            (r) =>
              !r.replaced_by && r.state !== 'orphan' && r.workspace_id === context.workspace_id,
          )
          if (
            resources.length !== 1 ||
            resources[0].type !== 'mount' ||
            resources[0].workspace_id !== context.workspace_id ||
            resources[0].state !== 'ready' ||
            resources[0].observed_mode !== 'read_write' ||
            !resources[0].external_id
          )
            fail('invalid_transition', 'Writable run resource is not ready')
          const path = `${resourceRunPath(resourceRoot(task.owner_id, task.id), run.id)}/${input.relative_path}`
          if (
            (await pages((query) => repos.artifacts(tx, task.id, query))).some(
              (a) => a.run_id === run.id && a.path === path,
            )
          )
            fail('invalid_transition', 'Artifact path already registered')
          artifact = C.ArtifactSchema.parse({
            id: randomUUID(),
            task_id: task.id,
            work_item_id: run.work_item_id,
            run_id: run.id,
            path,
            checksum: input.checksum,
            size_bytes: input.size_bytes,
            media_type: input.media_type,
            created_at: now,
          })
          await repos.insertArtifact(tx, artifact)
        } else fail('invalid_input', 'Unsupported agent operation')
        if (
          !(await repos.saveTask(
            tx,
            { ...task, version: task.version + 1, updated_at: now },
            task.version,
          ))
        )
          fail('version_conflict', 'Task changed')
        const key = JSON.stringify(['agent', task.id, input.request_id])
        await repos.appendEvent(tx, {
          task_id: task.id,
          actor,
          kind: 'submission_changed',
          payload: {
            operation,
            run_id: run.id,
            request_id: input.request_id,
            ...(artifact ? { artifact_id: artifact.id, metadata_source: 'agent_declaration' } : {}),
          },
          dedupe_key: key,
          created_at: now,
        })
        await queue.enqueue(tx, {
          task_id: task.id,
          owner_id: task.owner_id,
          reason: 'command',
          dedupe_key: key,
          not_before: null,
        })
        response = {
          request_id: input.request_id,
          task_id: task.id,
          version: task.version + 1,
          status: 'applied',
          ...(artifact ? { artifact } : {}),
        }
      }
      await repos.saveCommand(tx, {
        ...record,
        status: 'accepted',
        response: JSON.parse(JSON.stringify(response)),
        completed_at: now,
      })
      return response
    })
  }
  return {
    report: async (context, input) =>
      C.CommandResponseSchema.parse(
        await write(context, 'report', C.ReportInputSchema.parse(input)),
      ),
    submitReview: async (context, input) =>
      C.CommandResponseSchema.parse(
        await write(context, 'submit_review', C.SubmitReviewInputSchema.parse(input)),
      ),
    registerArtifact: async (context, input) =>
      C.RegisterArtifactOutcomeSchema.parse(
        await write(context, 'register_artifact', C.RegisterArtifactInputSchema.parse(input)),
      ),
  }
}
