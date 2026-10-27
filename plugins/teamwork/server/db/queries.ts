import * as C from '../../contracts/index.js'
import { decode, one, page } from './sql.js'

async function summary(tx: C.Tx, task: C.Task, now: string): Promise<C.TaskSummary> {
  const items = (
    await tx.query('SELECT * FROM teamwork_v3_work_items WHERE task_id=$1 ORDER BY id', [task.id])
  ).rows.map((r) => decode(C.WorkItemSchema, r))
  const runs = (
    await tx.query('SELECT * FROM teamwork_v3_runs WHERE task_id=$1 ORDER BY id', [task.id])
  ).rows.map((r) => decode(C.RunSchema, r))
  const required = items.filter((i) => i.required)
  const badges: C.TaskSummary['badges'] = []
  if (runs.some((r) => r.status === 'unknown')) badges.push('unknown')
  if (runs.some((r) => r.status === 'waiting_input')) badges.push('waiting_input')
  if (task.control_intent === 'cancel') badges.push('cancelling')
  if (runs.some((r) => r.next_retry_at && Date.parse(r.next_retry_at) <= Date.parse(now)))
    badges.push('retry_due')
  const latest = await tx.query<{ payload: Record<string, unknown> }>(
    "SELECT payload FROM teamwork_v3_events WHERE task_id=$1 AND payload ? 'progress' ORDER BY id DESC LIMIT 1",
    [task.id],
  )
  const progress = latest.rows[0]?.payload.progress
  return {
    task,
    progress: {
      planning_frozen: task.workflow_snapshot !== null,
      required_total: required.length,
      required_accepted: required.filter((i) => i.status === 'done').length,
      submitted: items.filter((i) => i.status === 'submitted').length,
      unmet_dependencies: items.reduce(
        (count, item) =>
          count +
          item.dependency_ids.filter((id) => !items.some((i) => i.id === id && i.status === 'done'))
            .length,
        0,
      ),
      running_agents: runs.filter((r) =>
        ['starting', 'running', 'waiting_input'].includes(r.status),
      ).length,
      latest_progress: typeof progress === 'string' ? progress : null,
    },
    // Command eligibility belongs to T1, never infer authorization in storage.
    allowed_commands: [],
    badges,
    current_member_ids: [
      ...new Set(items.filter((i) => i.status === 'running').map((i) => i.assignee_id)),
    ],
  }
}

async function snapshot(tx: C.Tx) {
  const { rows } = await tx.query<{ time: Date; version: string }>(
    'SELECT transaction_timestamp() AS time, txid_current()::text AS version',
  )
  return { serverTime: rows[0].time.toISOString(), snapshotVersion: rows[0].version }
}

export async function getDetail(tx: C.Tx, owner: string, id: string): Promise<C.TaskDetail | null> {
  const task = await one(tx, 'tasks', C.TaskSchema, 'id=$1 AND owner_id=$2', [id, owner])
  if (!task) return null
  const stamp = await snapshot(tx)
  const run = task.result_run_id
    ? await one(tx, 'runs', C.RunSchema, 'task_id=$1 AND id=$2', [id, task.result_run_id])
    : null
  return {
    ...(await summary(tx, task, stamp.serverTime)),
    ...stamp,
    current_submission: run?.result ?? null,
  }
}

export async function listTasks(
  tx: C.Tx,
  owner: string,
  input: C.BoardQuery,
): Promise<C.BoardSnapshot> {
  const query = C.BoardQuerySchema.parse(input)
  const args: unknown[] = [owner]
  const predicates = ['owner_id=$1']
  for (const [column, value] of [
    ['coordinator_id', query.coordinator_id],
    ['priority', query.priority],
  ] as const) {
    if (value) {
      args.push(value)
      predicates.push(`${column}=$${args.length}`)
    }
  }
  if (query.q) {
    args.push(query.q)
    predicates.push(`strpos(lower(title || ' ' || brief),lower($${args.length}))>0`)
  }
  if (query.member_id) {
    args.push(query.member_id)
    predicates.push(
      `EXISTS (SELECT 1 FROM teamwork_v3_work_items i WHERE i.task_id=teamwork_v3_tasks.id AND i.assignee_id=$${args.length})`,
    )
  }
  const filter = predicates.join(' AND ')
  const stamp = await snapshot(tx)
  const columns = {} as C.BoardSnapshot['columns']
  for (const status of C.TaskStatusSchema.options) {
    const result = await page(
      tx,
      'tasks',
      C.TaskSchema,
      `${filter} AND status=$${args.length + 1}`,
      [...args, status],
      query.columns[status] ?? {},
    )
    const items: C.TaskSummary[] = []
    for (const task of result.items) items.push(await summary(tx, task, stamp.serverTime))
    columns[status] = { ...result, items }
  }
  const { rows } = await tx.query<{
    running_runs: string
    waiting_input: string
    retry_due: string
  }>(
    `WITH selected AS (SELECT id FROM teamwork_v3_tasks WHERE ${filter}) SELECT count(*) FILTER (WHERE r.status='running') AS running_runs, count(*) FILTER (WHERE r.status='waiting_input') AS waiting_input, count(DISTINCT r.task_id) FILTER (WHERE r.next_retry_at <= transaction_timestamp()) AS retry_due FROM teamwork_v3_runs r JOIN selected s ON s.id=r.task_id`,
    args,
  )
  return {
    columns,
    ...stamp,
    metrics: {
      tasks: Object.values(columns).reduce((n, col) => n + col.total, 0),
      running_runs: Number(rows[0].running_runs),
      waiting_input: Number(rows[0].waiting_input),
      retry_due: Number(rows[0].retry_due),
      in_review: columns.in_review.total,
    },
  }
}
