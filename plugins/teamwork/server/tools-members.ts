import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import * as C from '../contracts/index.js'
import { agentTask, checkVersion, fail } from './authz.js'
import { canonical } from './commands.js'
import { validateWorkItemGraph } from './db/work-items.js'
import type { Clock, McpSessionContext, QueuePort, Repos } from './ports.js'
import { allPages } from './state-machine.js'
import type { TeamworkToolServer } from './tools.js'

interface Dependencies {
  repos: Repos
  queue: QueuePort
  clock: Clock
  authorizeAssignees(tx: C.Tx, task: C.Task, workspaceIds: readonly string[]): Promise<boolean>
}

export async function isMemberPlanFrozen(repos: Repos, tx: C.Tx, taskId: string): Promise<boolean> {
  const marker = await repos.getCommand(tx, `teamwork:plan:${taskId}`, 'frozen')
  return marker?.status === 'accepted'
}

export function createMemberTools({ repos, queue, clock, authorizeAssignees }: Dependencies) {
  async function write<
    Input extends C.PlanItemsInput | C.AcceptItemInput | C.ReworkItemInput,
    Result extends C.ToolWriteOutcome,
  >(
    context: McpSessionContext,
    operation: 'plan_items' | 'accept_item' | 'rework_item',
    input: Input,
    decode: (value: unknown) => Result,
    apply: (tx: C.Tx, task: C.Task, actor: C.Actor, now: string) => Promise<Partial<Result>>,
  ): Promise<Result> {
    return repos.withTx(async (tx) => {
      const { task, actor, submitted } = await agentTask(repos, tx, context, input.run_ref)
      if (submitted) fail('invalid_transition', 'Submission has frozen this turn')
      const scope = `task:${task.id}`
      const hash = createHash('sha256').update(canonical({ operation, input })).digest('hex')
      const previous = await repos.getCommand(tx, scope, input.request_id)
      if (previous) {
        if (
          previous.payload_hash !== hash ||
          !isDeepStrictEqual(previous.actor, actor) ||
          previous.status !== 'accepted'
        ) {
          fail(
            'idempotency_conflict',
            'Request identity has a different payload, actor, or outcome',
          )
        }
        return decode(previous.response)
      }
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
      const detail = await apply(tx, task, actor, now)
      const response = decode({
        ...detail,
        task_id: task.id,
        request_id: input.request_id,
        version: task.version + 1,
        status: 'applied',
      })
      if (
        !(await repos.saveTask(
          tx,
          { ...task, version: response.version, updated_at: now },
          task.version,
        ))
      ) {
        fail('version_conflict', 'Task changed')
      }
      const dedupe = JSON.stringify(['members', task.id, input.request_id])
      await repos.appendEvent(tx, {
        actor,
        task_id: task.id,
        kind: 'work_item_changed',
        dedupe_key: dedupe,
        created_at: now,
        payload: {
          operation,
          request_id: input.request_id,
          run_id: input.run_ref.run_id,
          ...('items' in input
            ? { item_ids: input.items.map((item) => item.id), frozen: input.freeze }
            : { work_item_id: input.work_item_id, result_run_id: input.result_run_id }),
        },
      })
      await queue.enqueue(tx, {
        task_id: task.id,
        owner_id: task.owner_id,
        reason: 'command',
        dedupe_key: dedupe,
        not_before: null,
      })
      await repos.saveCommand(tx, {
        ...record,
        status: 'accepted',
        response: JSON.parse(JSON.stringify(response)),
        completed_at: now,
      })
      return response
    })
  }

  async function plan(context: McpSessionContext, input: C.PlanItemsInput) {
    return write(
      context,
      'plan_items',
      input,
      C.PlanItemsOutcomeSchema.parse,
      async (tx, task, actor, now) => {
        if (await isMemberPlanFrozen(repos, tx, task.id))
          fail('invalid_transition', 'Member plan is frozen')
        const existing = await allPages((query) => repos.workItems(tx, task.id, query))
        const byId = new Map(existing.map((item) => [item.id, item]))
        const updates = new Map<string, C.WorkItem>()
        for (const item of input.items) {
          if (updates.has(item.id)) fail('invalid_input', 'Work item IDs must be unique')
          const old = byId.get(item.id)
          if ((!old && (await repos.getWorkItem(tx, item.id))) || (old && old.status !== 'ready')) {
            fail('invalid_transition', 'Work item cannot be planned')
          }
          updates.set(item.id, {
            ...item,
            task_id: task.id,
            status: 'ready',
            version: old ? old.version + 1 : 0,
            result_run_id: null,
            submission: null,
            blocked_reason: null,
            rework_reason: null,
            created_at: old?.created_at ?? now,
            updated_at: now,
          })
        }
        const fullPlan = new Map([...byId, ...updates])
        validateWorkItemGraph(fullPlan)
        const assignees = [...new Set([...fullPlan.values()].map((item) => item.assignee_id))]
        if (!(await authorizeAssignees(tx, task, assignees)))
          fail('not_found', 'Member workspace unavailable')
        for (const item of updates.values()) {
          const old = byId.get(item.id)
          if (!old) await repos.insertWorkItem(tx, item)
          else if (!(await repos.saveWorkItem(tx, item, old.version)))
            fail('version_conflict', 'Work item changed')
        }
        if (
          input.freeze &&
          !(await repos.claimCommand(tx, {
            scope_key: `teamwork:plan:${task.id}`,
            request_id: 'frozen',
            payload_hash: createHash('sha256')
              .update(canonical({ task: task.id, request: input.request_id }))
              .digest('hex'),
            actor,
            status: 'accepted',
            response: { task_id: task.id, request_id: input.request_id },
            created_at: now,
            completed_at: now,
          }))
        )
          fail('idempotency_conflict', 'Member plan already frozen')
        return { items: [...fullPlan.values()] }
      },
    )
  }

  async function change(
    context: McpSessionContext,
    input: C.AcceptItemInput | C.ReworkItemInput,
    operation: 'accept_item' | 'rework_item',
  ) {
    return write(
      context,
      operation,
      input,
      C.ToolWriteOutcomeSchema.parse,
      async (tx, task, _actor, now) => {
        const item = await repos.getWorkItem(tx, input.work_item_id)
        if (!item || item.task_id !== task.id) fail('not_found', 'Work item not found')
        if (!(await isMemberPlanFrozen(repos, tx, task.id)))
          fail('invalid_transition', 'Member plan is open')
        const candidate =
          item.status === 'submitted'
            ? item.result_run_id
            : item.status === 'blocked' && item.blocked_reason?.code === 'execution_failed'
              ? item.blocked_reason.run_id
              : null
        if (!candidate || candidate !== input.result_run_id)
          fail('version_conflict', 'Member result changed')
        const run = await repos.getRun(tx, candidate)
        if (
          !run ||
          run.task_id !== task.id ||
          run.kind !== 'member' ||
          run.work_item_id !== item.id ||
          !run.outcome_applied_at ||
          !['succeeded', 'failed', 'interrupted'].includes(run.status)
        )
          fail('invalid_transition', 'Member execution has not settled')
        if (
          (await repos.activeRuns(tx, task.id)).some((active) => active.work_item_id === item.id)
        ) {
          fail('invalid_transition', 'Member still has an active execution')
        }
        let next: C.WorkItem
        if ('submission_digest' in input) {
          if (
            item.status !== 'submitted' ||
            run.status !== 'succeeded' ||
            item.submission?.digest !== input.submission_digest ||
            !isDeepStrictEqual(item.submission, run.result)
          )
            fail('version_conflict', 'Member submission changed')
          next = { ...item, status: 'done', blocked_reason: null }
        } else {
          next = {
            ...item,
            status: 'ready',
            result_run_id: null,
            submission: null,
            blocked_reason: null,
            rework_reason: input.reason,
          }
        }
        if (
          !(await repos.saveWorkItem(
            tx,
            { ...next, version: item.version + 1, updated_at: now },
            item.version,
          ))
        ) {
          fail('version_conflict', 'Work item changed')
        }
        return {}
      },
    )
  }

  return {
    planItems: (context: McpSessionContext, raw: unknown) =>
      plan(context, C.PlanItemsInputSchema.parse(raw)),
    acceptItem: (context: McpSessionContext, raw: unknown) =>
      change(context, C.AcceptItemInputSchema.parse(raw), 'accept_item'),
    reworkItem: (context: McpSessionContext, raw: unknown) =>
      change(context, C.ReworkItemInputSchema.parse(raw), 'rework_item'),
  }
}

export function registerMemberPlanningTools(
  server: TeamworkToolServer,
  context: McpSessionContext,
  tools: ReturnType<typeof createMemberTools>,
): void {
  const entries = [
    [
      'plan_items',
      'Plan member work and freeze the dependency graph before ending the turn.',
      C.PlanItemsInputSchema,
      tools.planItems,
    ],
    [
      'accept_item',
      'Accept the exact current member result and submission digest.',
      C.AcceptItemInputSchema,
      tools.acceptItem,
    ],
    [
      'rework_item',
      'Return a settled member result to its assignee with a reason.',
      C.ReworkItemInputSchema,
      tools.reworkItem,
    ],
  ] as const
  for (const [name, description, schema, execute] of entries) {
    server.registerTool(name, { description, inputSchema: schema.shape }, async (raw) => ({
      content: [{ type: 'text', text: JSON.stringify(await execute(context, raw)) }],
    }))
  }
}
