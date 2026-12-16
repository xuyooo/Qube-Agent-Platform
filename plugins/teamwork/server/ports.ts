import type { ManagedExecution } from '../../../internal/types/managed-execution.js'
import type { McpSessionContext } from '../../../internal/types/plugin-extensions.js'
import type {
  Actor,
  AfsArtifactVerificationInput,
  AfsArtifactVerificationOutcome,
  AfsInvalidationOutcome,
  AfsObservation,
  AfsOperation,
  AfsOutcome,
  Artifact,
  BoardQuery,
  BoardSnapshot,
  CommandRecord,
  CommandResponse,
  Context,
  ContextInput,
  Event,
  GuardOutcome,
  InitialContextInput,
  InputRecord,
  Page,
  PageQuery,
  PluginCommand,
  PluginSettings,
  ReconcileJob,
  ReconcileOutcome,
  Resource,
  ResourceOperationInput,
  ResourceOutcome,
  ReviewInput,
  Run,
  SessionBinding,
  Task,
  TaskCommand,
  TaskDetail,
  Tx,
  WithTx,
  WorkItem,
} from '../contracts/index.js'
import type {
  RegisterArtifactInput,
  RegisterArtifactOutcome,
  ReportInput,
  SubmitReviewInput,
} from '../contracts/tools.js'

export type { ExecutionPort } from '../../../internal/types/managed-execution.js'
export type {
  PluginGuard,
  PluginGuardRegistry,
  McpScopeRegistry,
  McpScopeRegistration,
  McpSessionContext,
} from '../../../internal/types/plugin-extensions.js'
export type {
  TeamworkClient,
  HostSessionView,
  PluginManifest,
  Tx,
  WithTx,
} from '../contracts/index.js'

/** Repositories never own BEGIN/COMMIT. All reads and writes share the supplied Tx.
 * getTask(lock=true) and getSettings(lock=true) take row locks. Owner filtering
 * precedes command replay; CAS writes return false on version/sequence conflict.
 */
export interface Repos {
  withTx: WithTx
  getTask(tx: Tx, taskId: string, ownerId: string, lock: boolean): Promise<Task | null>
  insertTask(tx: Tx, task: Task): Promise<void>
  saveTask(tx: Tx, task: Task, expectedVersion: number): Promise<boolean>
  listTasks(tx: Tx, ownerId: string, query: BoardQuery): Promise<BoardSnapshot>
  getDetail(tx: Tx, ownerId: string, taskId: string): Promise<TaskDetail | null>
  getCommand(tx: Tx, scopeKey: string, requestId: string): Promise<CommandRecord | null>
  claimCommand(tx: Tx, command: CommandRecord): Promise<boolean>
  saveCommand(tx: Tx, command: CommandRecord): Promise<void>
  appendEvent(tx: Tx, event: Omit<Event, 'id'>): Promise<Event>
  events(tx: Tx, taskId: string, query: PageQuery): Promise<Page<Event>>
  getRun(tx: Tx, runId: string): Promise<Run | null>
  insertRun(tx: Tx, run: Run): Promise<boolean>
  saveRun(tx: Tx, run: Run, expectedSeq: number): Promise<boolean>
  runs(tx: Tx, taskId: string, query: PageQuery): Promise<Page<Run>>
  activeRuns(tx: Tx, taskId: string): Promise<Run[]>
  getWorkItem(tx: Tx, itemId: string): Promise<WorkItem | null>
  insertWorkItem(tx: Tx, item: WorkItem): Promise<void>
  saveWorkItem(tx: Tx, item: WorkItem, expectedVersion: number): Promise<boolean>
  workItems(tx: Tx, taskId: string, query: PageQuery): Promise<Page<WorkItem>>
  resources(tx: Tx, taskId: string): Promise<Resource[]>
  insertResource(tx: Tx, resource: Resource): Promise<void>
  saveResource(
    tx: Tx,
    resource: Resource,
    expectedOpId: string | null,
    expectedVersion: number,
  ): Promise<boolean>
  sessions(tx: Tx, taskId: string, query: PageQuery): Promise<Page<SessionBinding>>
  getSession(tx: Tx, sessionId: string): Promise<SessionBinding | null>
  bindSession(tx: Tx, binding: SessionBinding): Promise<void>
  artifacts(tx: Tx, taskId: string, query: PageQuery): Promise<Page<Artifact>>
  insertArtifact(tx: Tx, artifact: Artifact): Promise<void>
  insertInput(tx: Tx, input: InputRecord): Promise<void>
  pendingInputs(tx: Tx, taskId: string): Promise<InputRecord[]>
  consumeInputs(tx: Tx, taskId: string, ids: string[], runId: string): Promise<void>
  isHostEnabled(tx: Tx): Promise<boolean>
  getSettings(tx: Tx, lock: boolean): Promise<PluginSettings>
  saveSettings(tx: Tx, settings: PluginSettings, expectedVersion: number): Promise<boolean>
  unsettledTasks(tx: Tx, query: PageQuery): Promise<Page<Pick<Task, 'id' | 'owner_id'>>>
}
export interface QueuePort {
  /** Must pass tx.db to pg-boss send; rollback leaves no queued message. */
  enqueue(tx: Tx, job: ReconcileJob): Promise<string | null>
}
export interface Clock {
  now(): Date
}
export interface StateMachine {
  apply(tx: Tx, task: Task, command: TaskCommand, actor: Actor): Promise<CommandResponse>
}
/** Context is supplied by authenticated Host, never tool JSON. Owns Settings -> Task Tx. */
export interface AgentCommands {
  report(context: McpSessionContext, input: ReportInput): Promise<CommandResponse>
  submitReview(context: McpSessionContext, input: SubmitReviewInput): Promise<CommandResponse>
  registerArtifact(
    context: McpSessionContext,
    input: RegisterArtifactInput,
  ): Promise<RegisterArtifactOutcome>
}
export interface Reconciler {
  reconcile(job: ReconcileJob): Promise<ReconcileOutcome>
}
export interface RunLifecycle {
  claim(tx: Tx, run: Run): Promise<boolean>
  /** Sole writer of execution fields; stale seq and terminal rollback are ignored. */
  project(tx: Tx, runId: string, execution: ManagedExecution): Promise<Run>
  applyOutcome(tx: Tx, runId: string): Promise<boolean>
  dispatch(runId: string): Promise<void>
  interrupt(runId: string, requestId: string): Promise<void>
  resolve(runId: string): Promise<void>
}
export interface ContextBuilder {
  build(input: ContextInput): Promise<Context>
}
/** T4 factory captures the trusted job owner; no prepare, dispatch, or resource mutation. */
export interface InitialContextBuilder {
  buildInitial(input: InitialContextInput): Promise<Context>
}
export interface ResourceManager {
  prepare(taskId: string): Promise<ResourceOutcome>
  operate(input: ResourceOperationInput): Promise<ResourceOutcome>
  seal(input: ReviewInput): Promise<ResourceOutcome>
  verify(input: ReviewInput): Promise<ResourceOutcome>
  restore(taskId: string): Promise<ResourceOutcome>
  release(taskId: string): Promise<ResourceOutcome>
  probe(taskId: string): Promise<ResourceOutcome>
}
export interface AfsPort {
  /** A verified snapshot only. Paths and seals are taken from the recorded manifest. */
  readArtifact?(
    input: AfsArtifactVerificationInput,
    snapshotId: string,
    artifactId: string,
    offset: number,
  ): Promise<Uint8Array>
  /** Read-only; unknown MUST preserve uncertain occupancy. No mutation retry. */
  verifyOperation(input: AfsOperation): Promise<AfsInvalidationOutcome>
  /** Fresh bytes + immutable snapshot evidence, never probe.digest or DB checksums alone. */
  verifyArtifacts(input: AfsArtifactVerificationInput): Promise<AfsArtifactVerificationOutcome>
  execute(input: AfsOperation): Promise<AfsOutcome>
  probe(
    input: Pick<
      AfsOperation,
      'owner_id' | 'task_id' | 'resource_id' | 'external_id' | 'workspace_id' | 'path'
    >,
  ): Promise<AfsObservation>
}
export interface LifecycleGuard {
  canStart(tx: Tx, actor: Actor): Promise<GuardOutcome>
  canContinue(tx: Tx, task: Task): Promise<GuardOutcome>
  canChange(tx: Tx, actor: Actor, command: PluginCommand): Promise<GuardOutcome>
  canUninstall(tx: Tx, actor: Actor): Promise<GuardOutcome>
}
