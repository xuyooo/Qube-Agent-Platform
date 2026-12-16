import * as C from '../../contracts/index.js'
import type { Clock, QueuePort, Repos } from '../../server/ports.js'
import { detailFixture } from '../mocks/fixtures.js'
import { FakeClock } from './clock.js'
import { FakeError, page } from './control.js'

type State = {
  tasks: Map<string, C.Task>
  runs: Map<string, C.Run>
  items: Map<string, C.WorkItem>
  resources: Map<string, C.Resource>
  commands: Map<string, C.CommandRecord>
  events: C.Event[]
  sessions: Map<string, C.SessionBinding>
  artifacts: Map<string, C.Artifact>
  inputs: Map<string, C.InputRecord>
  settings: C.PluginSettings
  jobs: Array<{ id: string; job: C.ReconcileJob }>
  sequence: number
}
const active = (run: C.Run) =>
  ['queued', 'starting', 'running', 'waiting_input', 'unknown'].includes(run.status)
const terminal = (run: C.Run) => ['succeeded', 'failed', 'interrupted'].includes(run.status)
const key = (...parts: string[]) => JSON.stringify(parts)
const unique = () => {
  throw new FakeError(409, 'unique_violation')
}

/** Serialized transactions model atomicity, NOT PostgreSQL row-lock isolation/performance.
 * Unsupported SQL throws; no SQL parser or production database is hidden here.
 */
export class InMemoryRepos implements Repos {
  private state: State
  private contexts = new WeakMap<C.Tx, State>()
  private tail: Promise<void> = Promise.resolve()
  failNextCommit: Error | null = null
  constructor(readonly clock: Clock = new FakeClock()) {
    this.state = {
      tasks: new Map(),
      runs: new Map(),
      items: new Map(),
      resources: new Map(),
      commands: new Map(),
      events: [],
      sessions: new Map(),
      artifacts: new Map(),
      inputs: new Map(),
      jobs: [],
      sequence: 0,
      settings: {
        lifecycle: 'active',
        protocol_major: 1,
        version: 0,
        actor: { id: 'system', kind: 'system' },
        updated_at: clock.now().toISOString(),
      },
    }
  }
  readonly withTx: C.WithTx = async (work) => {
    const before = this.tail
    let release!: () => void
    this.tail = new Promise<void>((resolve) => {
      release = resolve
    })
    await before
    const draft = structuredClone(this.state)
    const tx: C.Tx = {
      query: () => {
        throw new Error('InMemoryRepos does not execute SQL')
      },
      db: {
        executeSql: async (sql, values) => {
          this.data(tx)
          if (sql !== '/* FakeQueue.enqueue */' || !values) throw new Error('Unsupported fake SQL')
          const job = C.ReconcileJobSchema.parse(values[0])
          if (draft.jobs.some((entry) => entry.job.dedupe_key === job.dedupe_key))
            return { rows: [] }
          const id = `job-${++draft.sequence}`
          draft.jobs.push({ id, job: structuredClone(job) })
          return { rows: [{ id }] }
        },
      },
    }
    this.contexts.set(tx, draft)
    try {
      const result = await work(tx)
      if (this.failNextCommit) {
        const error = this.failNextCommit
        this.failNextCommit = null
        throw error
      }
      this.state = draft
      return result
    } finally {
      this.contexts.delete(tx)
      release()
    }
  }
  private data(tx: C.Tx): State {
    const state = this.contexts.get(tx)
    if (!state) throw new Error('Foreign or completed transaction')
    return state
  }
  committedJobs() {
    return structuredClone(this.state.jobs)
  }
  ownsTransaction(tx: C.Tx) {
    return this.contexts.has(tx)
  }
  private taskExists(s: State, id: string) {
    if (!s.tasks.has(id)) throw new FakeError(409, 'foreign_key_violation')
  }
  async getTask(tx: C.Tx, id: string, owner: string, _lock: boolean) {
    const row = this.data(tx).tasks.get(id)
    return row?.owner_id === owner ? structuredClone(row) : null
  }
  async insertTask(tx: C.Tx, task: C.Task) {
    const s = this.data(tx)
    if (s.tasks.has(task.id)) unique()
    s.tasks.set(task.id, C.TaskSchema.parse(task))
  }
  async saveTask(tx: C.Tx, task: C.Task, expected: number) {
    const s = this.data(tx)
    const old = s.tasks.get(task.id)
    if (!old || old.version !== expected || old.owner_id !== task.owner_id) return false
    s.tasks.set(task.id, C.TaskSchema.parse(task))
    return true
  }
  private detail(s: State, task: C.Task): C.TaskDetail {
    const items = [...s.items.values()].filter((r) => r.task_id === task.id)
    const runs = [...s.runs.values()].filter((r) => r.task_id === task.id)
    const required = items.filter((r) => r.required)
    const badges: C.TaskDetail['badges'] = []
    if (runs.some((r) => r.status === 'unknown')) badges.push('unknown')
    if (runs.some((r) => r.status === 'waiting_input')) badges.push('waiting_input')
    if (task.control_intent === 'cancel') badges.push('cancelling')
    if (runs.some((r) => r.next_retry_at && r.next_retry_at <= this.clock.now().toISOString()))
      badges.push('retry_due')
    return detailFixture(task, {
      progress: {
        planning_frozen: task.workflow_snapshot !== null,
        required_total: required.length,
        required_accepted: required.filter((i) => i.status === 'done').length,
        submitted: items.filter((i) => i.status === 'submitted').length,
        unmet_dependencies: items.reduce(
          (n, i) => n + i.dependency_ids.filter((id) => s.items.get(id)?.status !== 'done').length,
          0,
        ),
        running_agents: runs.filter((r) =>
          ['starting', 'running', 'waiting_input'].includes(r.status),
        ).length,
        latest_progress: null,
      },
      badges,
      current_member_ids: items.filter((i) => i.status === 'running').map((i) => i.assignee_id),
      current_submission: task.result_run_id
        ? (s.runs.get(task.result_run_id)?.result ?? null)
        : null,
      serverTime: this.clock.now().toISOString(),
      snapshotVersion: String(task.version),
    })
  }
  async getDetail(tx: C.Tx, owner: string, id: string) {
    const s = this.data(tx)
    const task = await this.getTask(tx, id, owner, false)
    return task ? this.detail(s, task) : null
  }
  async listTasks(tx: C.Tx, owner: string, input: C.BoardQuery): Promise<C.BoardSnapshot> {
    const query = C.BoardQuerySchema.parse(input)
    const s = this.data(tx)
    const tasks = [...s.tasks.values()]
      .filter(
        (t) =>
          t.owner_id === owner &&
          (!query.priority || t.priority === query.priority) &&
          (!query.coordinator_id || t.coordinator_id === query.coordinator_id) &&
          (!query.q || `${t.title} ${t.brief}`.toLowerCase().includes(query.q.toLowerCase())) &&
          (!query.member_id ||
            [...s.items.values()].some(
              (i) => i.task_id === t.id && i.assignee_id === query.member_id,
            )),
      )
      .sort((a, b) => a.id.localeCompare(b.id))
    const details = tasks.map((t) => this.detail(s, t))
    const columns = Object.fromEntries(
      C.TaskStatusSchema.options.map((status) => [
        status,
        page(
          details
            .filter((d) => d.task.status === status)
            .map(
              ({
                serverTime: _time,
                snapshotVersion: _version,
                current_submission: _submission,
                ...summary
              }) => summary,
            ),
          query.columns[status] ?? {},
        ),
      ]),
    )
    const runs = [...s.runs.values()].filter((r) => tasks.some((t) => t.id === r.task_id))
    return C.BoardSnapshotSchema.parse({
      columns,
      serverTime: this.clock.now().toISOString(),
      snapshotVersion: String(s.sequence),
      metrics: {
        tasks: tasks.length,
        running_runs: runs.filter((r) => r.status === 'running').length,
        waiting_input: runs.filter((r) => r.status === 'waiting_input').length,
        retry_due: details.filter((d) => d.badges.includes('retry_due')).length,
        in_review: tasks.filter((t) => t.status === 'in_review').length,
      },
    })
  }
  async getCommand(tx: C.Tx, scope: string, request: string): Promise<C.CommandRecord | null> {
    return structuredClone(this.data(tx).commands.get(key(scope, request)) ?? null)
  }
  async claimCommand(tx: C.Tx, command: C.CommandRecord) {
    const s = this.data(tx)
    const k = key(command.scope_key, command.request_id)
    if (s.commands.has(k)) return false
    s.commands.set(k, C.CommandRecordSchema.parse(command))
    return true
  }
  async saveCommand(tx: C.Tx, command: C.CommandRecord) {
    const s = this.data(tx)
    const k = key(command.scope_key, command.request_id)
    if (!s.commands.has(k)) throw new Error('Command not claimed')
    s.commands.set(k, C.CommandRecordSchema.parse(command))
  }
  async appendEvent(tx: C.Tx, event: Omit<C.Event, 'id'>): Promise<C.Event> {
    const s = this.data(tx)
    this.taskExists(s, event.task_id)
    const old = s.events.find((e) => e.dedupe_key === event.dedupe_key)
    if (old) return structuredClone(old)
    const row = C.EventSchema.parse({ ...event, id: String(++s.sequence) })
    s.events.push(row)
    return structuredClone(row)
  }
  async events(tx: C.Tx, task: string, query: C.PageQuery): Promise<C.Page<C.Event>> {
    return page(
      this.data(tx).events.filter((e) => e.task_id === task),
      query,
    )
  }
  async getRun(tx: C.Tx, id: string) {
    return structuredClone(this.data(tx).runs.get(id) ?? null)
  }
  private runConflict(s: State, run: C.Run) {
    return [...s.runs.values()].some(
      (r) =>
        r.id !== run.id &&
        (r.dispatch_key === run.dispatch_key ||
          (run.execution_id !== null && r.execution_id === run.execution_id) ||
          (active(r) &&
            active(run) &&
            r.task_id === run.task_id &&
            r.work_item_id === run.work_item_id)),
    )
  }
  async insertRun(tx: C.Tx, run: C.Run) {
    const s = this.data(tx)
    this.taskExists(s, run.task_id)
    if (run.work_item_id && s.items.get(run.work_item_id)?.task_id !== run.task_id)
      throw new FakeError(409, 'foreign_key_violation')
    if (s.runs.has(run.id) || this.runConflict(s, run)) return false
    s.runs.set(run.id, C.RunSchema.parse(run))
    return true
  }
  async saveRun(tx: C.Tx, run: C.Run, seq: number) {
    const s = this.data(tx)
    const old = s.runs.get(run.id)
    if (
      !old ||
      old.applied_exec_seq !== seq ||
      run.applied_exec_seq < seq ||
      (terminal(old) && old.status !== run.status) ||
      this.runConflict(s, run)
    )
      return false
    s.runs.set(run.id, C.RunSchema.parse(run))
    return true
  }
  async runs(tx: C.Tx, task: string, query: C.PageQuery) {
    return page(
      [...this.data(tx).runs.values()].filter((r) => r.task_id === task),
      query,
    )
  }
  async activeRuns(tx: C.Tx, task: string) {
    return structuredClone(
      [...this.data(tx).runs.values()].filter((r) => r.task_id === task && active(r)),
    )
  }
  async getWorkItem(tx: C.Tx, id: string) {
    return structuredClone(this.data(tx).items.get(id) ?? null)
  }
  async insertWorkItem(tx: C.Tx, item: C.WorkItem) {
    const s = this.data(tx)
    this.taskExists(s, item.task_id)
    if (s.items.has(item.id)) unique()
    s.items.set(item.id, C.WorkItemSchema.parse(item))
  }
  async saveWorkItem(tx: C.Tx, item: C.WorkItem, version: number) {
    const s = this.data(tx)
    if (s.items.get(item.id)?.version !== version) return false
    s.items.set(item.id, C.WorkItemSchema.parse(item))
    return true
  }
  async workItems(tx: C.Tx, task: string, query: C.PageQuery) {
    return page(
      [...this.data(tx).items.values()].filter((i) => i.task_id === task),
      query,
    )
  }
  async resources(tx: C.Tx, task: string) {
    return structuredClone([...this.data(tx).resources.values()].filter((r) => r.task_id === task))
  }
  private resourceConflict(s: State, row: C.Resource) {
    return (
      row.replaced_by === null &&
      row.state !== 'orphan' &&
      [...s.resources.values()].some(
        (r) =>
          r.id !== row.id &&
          r.task_id === row.task_id &&
          r.workspace_id === row.workspace_id &&
          r.type === row.type &&
          r.replaced_by === null &&
          r.state !== 'orphan',
      )
    )
  }
  async insertResource(tx: C.Tx, row: C.Resource) {
    const s = this.data(tx)
    this.taskExists(s, row.task_id)
    if (s.resources.has(row.id) || this.resourceConflict(s, row)) unique()
    s.resources.set(row.id, C.ResourceSchema.parse(row))
  }
  async saveResource(tx: C.Tx, row: C.Resource, op: string | null, version: number) {
    const s = this.data(tx)
    const old = s.resources.get(row.id)
    if (!old || old.op_id !== op || old.version !== version || this.resourceConflict(s, row))
      return false
    s.resources.set(row.id, C.ResourceSchema.parse(row))
    return true
  }
  async sessions(tx: C.Tx, task: string, query: C.PageQuery) {
    return page(
      [...this.data(tx).sessions.values()].filter((r) => r.task_id === task),
      query,
    )
  }
  async getSession(tx: C.Tx, id: string) {
    return structuredClone(this.data(tx).sessions.get(id) ?? null)
  }
  async bindSession(tx: C.Tx, row: C.SessionBinding) {
    const s = this.data(tx)
    this.taskExists(s, row.task_id)
    const old = s.sessions.get(row.session_id)
    if (
      old &&
      (old.task_id !== row.task_id ||
        old.work_item_id !== row.work_item_id ||
        old.role !== row.role ||
        old.workspace_id !== row.workspace_id)
    )
      unique()
    s.sessions.set(row.session_id, C.SessionBindingSchema.parse(row))
  }
  async artifacts(tx: C.Tx, task: string, query: C.PageQuery) {
    return page(
      [...this.data(tx).artifacts.values()].filter((r) => r.task_id === task),
      query,
    )
  }
  async insertArtifact(tx: C.Tx, row: C.Artifact) {
    const s = this.data(tx)
    this.taskExists(s, row.task_id)
    if (s.artifacts.has(row.id)) unique()
    s.artifacts.set(row.id, C.ArtifactSchema.parse(row))
  }
  async insertInput(tx: C.Tx, row: C.InputRecord) {
    const s = this.data(tx)
    this.taskExists(s, row.task_id)
    if (
      s.inputs.has(row.id) ||
      [...s.inputs.values()].some(
        (i) => i.task_id === row.task_id && i.request_id === row.request_id,
      )
    )
      unique()
    s.inputs.set(row.id, C.InputRecordSchema.parse(row))
  }
  async pendingInputs(tx: C.Tx, task: string) {
    return structuredClone(
      [...this.data(tx).inputs.values()].filter(
        (r) => r.task_id === task && r.consumed_by_run_id === null,
      ),
    )
  }
  async consumeInputs(tx: C.Tx, task: string, ids: string[], run: string) {
    const s = this.data(tx)
    if (s.runs.get(run)?.task_id !== task) throw new FakeError(409, 'foreign_key_violation')
    for (const id of ids) {
      const row = s.inputs.get(id)
      if (row?.task_id === task && row.consumed_by_run_id === null)
        s.inputs.set(id, { ...row, consumed_by_run_id: run })
    }
  }
  async isHostEnabled(tx: C.Tx) {
    await this.getSettings(tx, false)
    return true
  }
  async getSettings(tx: C.Tx, _lock: boolean) {
    return structuredClone(this.data(tx).settings)
  }
  async saveSettings(tx: C.Tx, row: C.PluginSettings, version: number) {
    const s = this.data(tx)
    if (s.settings.version !== version) return false
    s.settings = C.PluginSettingsSchema.parse(row)
    return true
  }
  async unsettledTasks(tx: C.Tx, query: C.PageQuery) {
    return page(
      [...this.data(tx).tasks.values()]
        .filter((t) => !['done', 'cancelled', 'backlog'].includes(t.status))
        .map(({ id, owner_id }) => ({ id, owner_id })),
      query,
    )
  }
}

/** Uses the supplied transaction adapter, never a global queue or connection. */
export class FakeQueue implements QueuePort {
  readonly calls: C.ReconcileJob[] = []
  failNext: Error | null = null
  constructor(private readonly repos: InMemoryRepos) {}
  get messages() {
    return this.repos.committedJobs()
  }
  due(clock: Clock = this.repos.clock) {
    return this.messages.filter(
      ({ job }) => !job.not_before || job.not_before <= clock.now().toISOString(),
    )
  }
  async enqueue(tx: C.Tx, job: C.ReconcileJob): Promise<string | null> {
    if (!this.repos.ownsTransaction(tx)) throw new Error('Foreign or completed transaction')
    this.calls.push(structuredClone(job))
    if (this.failNext) {
      const error = this.failNext
      this.failNext = null
      throw error
    }
    const result = await tx.db.executeSql('/* FakeQueue.enqueue */', [
      C.ReconcileJobSchema.parse(job),
    ])
    return result.rows[0]?.id ?? null
  }
}
