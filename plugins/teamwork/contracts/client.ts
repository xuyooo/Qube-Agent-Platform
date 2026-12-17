import type {
  BoardQuery,
  BoardSnapshot,
  Capabilities,
  CommandResponse,
  InputRequest,
  InvalidationEvent,
  Page,
  PageQuery,
  RespondRequest,
  TaskDetail,
} from './api.js'
import type { CreateTaskInput, TaskCommand } from './commands.js'
import type { Artifact, Event, Run, SessionBinding, WorkItem } from './model.js'

export interface BusinessSubscription {
  onEvent(event: InvalidationEvent): void
  onConnection(state: 'connecting' | 'connected' | 'disconnected'): void
}
/** Host authentication is captured by the adapter; owner is never client-selected. */
export interface TeamworkClient {
  capabilities(): Promise<Capabilities>
  create(input: CreateTaskInput): Promise<TaskDetail>
  list(query: BoardQuery): Promise<BoardSnapshot>
  get(taskId: string): Promise<TaskDetail>
  commands(taskId: string, command: TaskCommand): Promise<CommandResponse>
  inputs(taskId: string, input: InputRequest): Promise<CommandResponse>
  respond(
    taskId: string,
    questionRequestId: string,
    input: RespondRequest,
  ): Promise<CommandResponse>
  workItems(taskId: string, query: PageQuery): Promise<Page<WorkItem>>
  runs(taskId: string, query: PageQuery): Promise<Page<Run>>
  sessions(taskId: string, query: PageQuery): Promise<Page<SessionBinding>>
  artifacts(taskId: string, query: PageQuery): Promise<Page<Artifact>>
  activity(taskId: string, query: PageQuery): Promise<Page<Event>>
  /** Subscribe before fetching a snapshot. Reconnect requires snapshot refresh. */
  subscribe(observer: BusinessSubscription): () => void
}
