import type { Pool, PoolClient } from 'pg'
import type {
  ExecutionCaller, ExecutionOwner, ManagedExecution, ManagedExecutionError,
  ManagedRuntimePort, ResolveExecutionInput, RespondExecutionInput,
} from '../../../../../internal/types/managed-execution.js'

export type ExecutionTx = Pick<PoolClient, 'query'>
export type ExecutionPool = Pick<Pool, 'connect'>
export type Operation = 'prepare' | 'dispatch' | 'get' | 'interrupt' | 'resolve' | 'respond' | 'subscribe'

export class ExecutionError extends Error {
  constructor(readonly detail: ManagedExecutionError) {
    super(detail.message)
    this.name = 'ExecutionError'
  }
  get status() { return this.detail.status }
  get code() { return this.detail.code }
}
export function missing(): never {
  throw new ExecutionError({ status: 404, code: 'not_found', message: 'Execution not found' })
}
export function conflict(code: 'dispatch_conflict' | 'execution_conflict' | 'session_owned' | 'request_conflict'): never {
  throw new ExecutionError({ status: 409, code, message: code })
}

/** Host supplies authenticated authority, never values selected by an HTTP body.
 * These checks run on the SAME transaction connection and must perform DB/local
 * checks only. They must recheck revocation, caller/service and owner_ref authority.
 * Workspace ownership is additionally enforced by Core against workspaces.user_id.
 */
export interface ExecutionAuthority {
  authorize(tx: ExecutionTx, operation: Operation, owner: ExecutionOwner, caller?: ExecutionCaller): Promise<boolean>
  authorizeResolution(tx: ExecutionTx, input: ResolveExecutionInput): Promise<boolean>
}

export interface ExecutionSlot { release(): void }
/** P2 must bridge the existing turn gate, not introduce a second capacity pool.
 * restore accounts an already running/unknown turn without waiting for capacity;
 * it must finish before the Host admits new ordinary or managed turns on startup.
 */
export interface ExecutionSlots {
  acquire(execution: ManagedExecution): Promise<ExecutionSlot>
  restore(execution: ManagedExecution): ExecutionSlot
}

/** ManagedRuntimePort has no native-response operation. This is an explicit P2
 * integration point, not a fabricated HTTP endpoint. The implementation must
 * atomically target the original execution/instance/question at the Runtime.
 * It must never resolve by session alone or start a new turn. Core calls it at
 * most once for a durable response_id; an ambiguous outcome is not retried.
 */
export interface NativeExecutionResponses {
  isPending(execution: ManagedExecution, requestId: string): Promise<boolean>
  respond(execution: ManagedExecution, input: RespondExecutionInput): Promise<void>
}

export interface ExecutionDependencies {
  pool: ExecutionPool
  authority: ExecutionAuthority
  slots: ExecutionSlots
  /** Pinned instance routing and authenticated transport; no latest-instance fallback. */
  runtimeFor(workspaceId: string, instanceId: string): ManagedRuntimePort
  responses: NativeExecutionResponses
  /** Verifies evidence that the old execution has stopped AND cannot later start.
   * Runs outside the transaction. A human attestation must be independently
   * authorized/audited by the Host, never accepted merely because text is nonempty.
   */
  verifyResolution(execution: ManagedExecution, input: ResolveExecutionInput): Promise<boolean>
  onBackgroundError(error: unknown): void
}
