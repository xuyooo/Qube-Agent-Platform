import type { BusinessSubscription, TeamworkClient } from '../../contracts/client.js'
import * as C from '../../contracts/index.js'
import { FakeError, Script } from './control.js'
import { InMemoryRepos } from './repos.js'

/** Queries use seeded records; writes are explicit scripts, never a second state machine. */
export class FakeTeamworkClient implements TeamworkClient {
  private observers = new Set<BusinessSubscription>()
  private permitted = true
  private connection: 'connecting' | 'connected' | 'disconnected' = 'connected'
  readonly details = new Map<string, C.TaskDetail>()
  readonly createScript = new Script<Parameters<TeamworkClient['create']>, C.TaskDetail>()
  readonly commandsScript = new Script<Parameters<TeamworkClient['commands']>, C.CommandResponse>()
  readonly inputsScript = new Script<Parameters<TeamworkClient['inputs']>, C.CommandResponse>()
  readonly respondScript = new Script<Parameters<TeamworkClient['respond']>, C.CommandResponse>()
  readonly capabilitiesScript = new Script<[], C.Capabilities>(() => ({
    protocol_major: 1,
    lifecycle: 'active',
    workerReady: true,
    members: false,
    runtimes: [],
  }))
  readonly listScript = new Script<[C.BoardQuery], C.BoardSnapshot>((q) =>
    this.repos.withTx((tx) => this.repos.listTasks(tx, this.ownerId, q)),
  )
  readonly getScript = new Script<[string], C.TaskDetail>(async (id) => {
    const detail =
      this.details.get(id) ??
      (await this.repos.withTx((tx) => this.repos.getDetail(tx, this.ownerId, id)))
    if (!detail || detail.task.owner_id !== this.ownerId) throw new FakeError(404, 'not_found')
    return structuredClone(detail)
  })
  constructor(
    readonly repos = new InMemoryRepos(),
    readonly ownerId = 'owner-1',
  ) {}
  revokePermission() {
    this.permitted = false
    this.setConnection('disconnected')
  }
  restorePermission() {
    this.permitted = true
  }
  private auth() {
    if (!this.permitted) throw new FakeError(404, 'not_found')
  }
  private async taskAuth(id: string) {
    this.auth()
    await this.get(id)
  }
  async capabilities() {
    this.auth()
    return C.CapabilitiesSchema.parse(await this.capabilitiesScript.invoke())
  }
  async create(input: C.CreateTaskInput) {
    this.auth()
    return C.TaskDetailSchema.parse(
      await this.createScript.invoke(C.CreateTaskInputSchema.parse(input)),
    )
  }
  async list(query: C.BoardQuery) {
    this.auth()
    const board = C.BoardSnapshotSchema.parse(
      await this.listScript.invoke(C.BoardQuerySchema.parse(query)),
    )
    for (const column of Object.values(board.columns))
      for (const summary of column.items) {
        const detail = this.details.get(summary.task.id)
        if (detail?.task.owner_id === this.ownerId)
          summary.allowed_commands = [...detail.allowed_commands]
      }
    return board
  }
  async get(id: string) {
    this.auth()
    return C.TaskDetailSchema.parse(await this.getScript.invoke(id))
  }
  async commands(id: string, command: C.TaskCommand) {
    await this.taskAuth(id)
    return C.CommandResponseSchema.parse(
      await this.commandsScript.invoke(id, C.TaskCommandSchema.parse(command)),
    )
  }
  async inputs(id: string, input: C.InputRequest) {
    await this.taskAuth(id)
    return C.CommandResponseSchema.parse(
      await this.inputsScript.invoke(id, C.InputRequestSchema.parse(input)),
    )
  }
  async respond(id: string, question: string, input: C.RespondRequest) {
    await this.taskAuth(id)
    return C.CommandResponseSchema.parse(
      await this.respondScript.invoke(id, question, C.RespondRequestSchema.parse(input)),
    )
  }
  async workItems(id: string, query: C.PageQuery) {
    await this.taskAuth(id)
    return this.repos.withTx((tx) => this.repos.workItems(tx, id, query))
  }
  async runs(id: string, query: C.PageQuery) {
    await this.taskAuth(id)
    return this.repos.withTx((tx) => this.repos.runs(tx, id, query))
  }
  async sessions(id: string, query: C.PageQuery) {
    await this.taskAuth(id)
    return this.repos.withTx((tx) => this.repos.sessions(tx, id, query))
  }
  async artifacts(id: string, query: C.PageQuery) {
    await this.taskAuth(id)
    return this.repos.withTx((tx) => this.repos.artifacts(tx, id, query))
  }
  async activity(id: string, query: C.PageQuery) {
    await this.taskAuth(id)
    return this.repos.withTx((tx) => this.repos.events(tx, id, query))
  }
  subscribe(observer: BusinessSubscription) {
    this.auth()
    this.observers.add(observer)
    observer.onConnection(this.connection)
    return () => {
      this.observers.delete(observer)
    }
  }
  get subscriberCount() {
    return this.observers.size
  }
  setConnection(state: typeof this.connection) {
    this.connection = state
    for (const observer of this.observers) observer.onConnection(state)
  }
  emit(event: C.InvalidationEvent) {
    if (this.connection !== 'connected' || !this.permitted) return
    for (const observer of this.observers) observer.onEvent(C.InvalidationEventSchema.parse(event))
  }
}
