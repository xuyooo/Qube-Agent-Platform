import { createHash, randomUUID } from 'node:crypto'
import * as E from '../../../internal/types/managed-execution.js'
import { hasOrdinaryTurn } from './agent.js'
import { CP_URL, cpAuthHeaders } from './config.js'
import { ownManagedSession } from './managed-sessions.js'
import { managedConfigured, managedWorkspaceId, runtimeInstanceId } from './managed-security.js'
import { ManagedTurn } from './managed-turn.js'

export class RuntimeError extends Error {
  constructor(readonly detail: E.ManagedExecutionError) { super(detail.code) }
}
export function runtimeError(status: E.ManagedExecutionError['status'], code: E.ManagedExecutionError['code']): never {
  throw new RuntimeError(E.ManagedExecutionErrorSchema.parse({ status, code, message: code }))
}
const terminal = (fact: E.RuntimeExecutionFact) => E.TERMINAL_EXECUTION_STATUSES.some(s => s === fact.status)
const copy = (fact: E.RuntimeExecutionFact) => structuredClone(fact)
type Entry = { fingerprint: string; fact: E.RuntimeExecutionFact; turn: ManagedTurn; stopping: boolean }

function sdkSessionId(sessionId: string): string {
  if (/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}(?![\s\S])/i.test(sessionId)) return sessionId
  // Claude requires a UUID while the wire permits opaque Session identifiers.
  // Keep the SDK transcript identity stable for resumes in the same workspace.
  const bytes = createHash('sha256')
    .update(JSON.stringify(['claude-code-session', managedWorkspaceId, sessionId]))
    .digest()
  bytes[6] = (bytes[6] & 0x0f) | 0x80
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = bytes.toString('hex', 0, 16)
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}
export interface NativeTarget extends E.RuntimeInterruptInput { workspace_id: string; session_id: string }

/** One server instance, no eviction. Every mutation before launching work is
 * synchronous; dispatch and fence therefore have one linearization point.
 */
export function createManagedRuntime() {
  const entries = new Map<string, Entry>()
  const fences = new Set<string>()
  const executions = new Map<string, string>()
  const sessions = new Map<string, Entry>()
  const owners = new Map<string, string>()
  const responses = new Map<string, string>()
  const receipts = new Map<string, string>()

  function target(input: E.RuntimeTarget) {
    if (!managedConfigured) runtimeError(503, 'capability_unavailable')
    if (input.expected_runtime_instance_id !== runtimeInstanceId) runtimeError(412, 'runtime_instance_mismatch')
  }
  function receipt(key: string, fingerprint: string) {
    const previous = receipts.get(key)
    if (previous !== undefined && previous !== fingerprint) runtimeError(409, 'request_conflict')
    receipts.set(key, fingerprint)
  }
  function dispatch(raw: E.RuntimeDispatchInput, sessionToken: string): Promise<E.RuntimeExecutionFact> {
    const input = E.RuntimeDispatchInputSchema.parse(raw)
    // Auth is performed by the HTTP adapter before this trusted in-process port.
    if (input.workspace_id !== managedWorkspaceId) runtimeError(404, 'not_found')
    target(input)
    const fingerprint = createHash('sha256').update(JSON.stringify([
      input.dispatch_key, input.execution_id, input.expected_runtime_instance_id, input.workspace_id,
      input.session_id, input.prompt, input.caller.actor_id, input.caller.service_id,
      input.owner.owner_id, input.owner.owner_ref,
    ])).digest('hex')
    const old = entries.get(input.dispatch_key)
    if (old) {
      if (old.fingerprint !== fingerprint) runtimeError(409, 'dispatch_conflict')
      return Promise.resolve(copy(old.fact))
    }
    if (fences.has(input.dispatch_key) || executions.has(input.execution_id)) runtimeError(409, 'execution_conflict')
    const sessionId = input.session_id ?? randomUUID()
    const claudeSessionId = sdkSessionId(sessionId)
    const owner = JSON.stringify([input.owner.owner_id, input.owner.owner_ref])
    const existingOwner = owners.get(claudeSessionId)
    if (existingOwner && existingOwner !== JSON.stringify([sessionId, owner])) {
      runtimeError(409, 'session_owned')
    }
    if (sessions.has(claudeSessionId) || hasOrdinaryTurn(sessionId) || hasOrdinaryTurn(claudeSessionId)) {
      runtimeError(409, 'session_owned')
    }
    if (!sessionToken || !CP_URL || !cpAuthHeaders().Authorization) runtimeError(503, 'capability_unavailable')
    const now = new Date().toISOString()
    const fact: E.RuntimeExecutionFact = {
      execution_id: input.execution_id, dispatch_key: input.dispatch_key,
      runtime_instance_id: runtimeInstanceId, session_id: sessionId,
      status: 'starting', seq: 0, result: null, failure: null, usage: null,
      started_at: now, ended_at: null, last_event_at: now,
    }
    const turn = new ManagedTurn(input.prompt, claudeSessionId, (patch) => {
      const entry = entries.get(input.dispatch_key)!
      if (terminal(entry.fact)) return
      const status = entry.stopping && patch.status && !E.TERMINAL_EXECUTION_STATUSES.some(s => s === patch.status)
        ? 'unknown' : patch.status ?? entry.fact.status
      const at = new Date().toISOString()
      entry.fact = E.RuntimeExecutionFactSchema.parse({ ...entry.fact, ...patch, status,
        seq: entry.fact.seq + 1, last_event_at: at,
        ended_at: E.TERMINAL_EXECUTION_STATUSES.some(s => s === status) ? at : null })
      if (terminal(entry.fact) && sessions.get(claudeSessionId) === entry) sessions.delete(claudeSessionId)
    })
    const entry: Entry = { fingerprint, fact, turn, stopping: false }
    // Reserve identity and the real handle before any await or SDK operation.
    entries.set(input.dispatch_key, entry)
    executions.set(input.execution_id, input.dispatch_key)
    sessions.set(claudeSessionId, entry)
    owners.set(claudeSessionId, JSON.stringify([sessionId, owner]))
    ownManagedSession(sessionId)
    ownManagedSession(claudeSessionId)
    const accepted = copy(fact)
    void turn.run(sessionToken)
    return Promise.resolve(accepted)
  }
  const port: Omit<E.ManagedRuntimePort, 'dispatch'> = {
    async capabilities() {
      if (!managedConfigured) runtimeError(503, 'capability_unavailable')
      return { runtime: 'claude-code', runtime_instance_id: runtimeInstanceId, protocol_major: 1,
        dispatch_deduplication: true, execution_lookup: true, atomic_fence: true, targeted_interrupt: true }
    },
    async lookup(raw) {
      const input = E.RuntimeTargetSchema.parse(raw); target(input)
      const entry = entries.get(input.dispatch_key)
      return entry ? { outcome: 'found', execution: copy(entry.fact) } : { outcome: 'not_found', authoritative: false }
    },
    async fence(raw) {
      const input = E.RuntimeTargetSchema.parse(raw); target(input)
      const entry = entries.get(input.dispatch_key)
      if (entry) return { outcome: 'accepted', execution: copy(entry.fact) }
      fences.add(input.dispatch_key)
      return { outcome: 'fenced', dispatch_key: input.dispatch_key, runtime_instance_id: runtimeInstanceId }
    },
    async interrupt(raw) {
      const input = E.RuntimeInterruptInputSchema.parse(raw); target(input)
      receipt(input.request_id, JSON.stringify([input.dispatch_key, input.execution_id, input.expected_runtime_instance_id]))
      const entry = entries.get(input.dispatch_key)
      if (!entry) return { outcome: fences.has(input.dispatch_key) ? 'fenced' : 'unknown' }
      if (entry.fact.execution_id !== input.execution_id) return { outcome: 'execution_mismatch' }
      if (terminal(entry.fact)) return E.RuntimeInterruptOutcomeSchema.parse({ outcome: 'ended', execution: copy(entry.fact) })
      if (!entry.stopping) {
        entry.stopping = true
        entry.fact = { ...entry.fact, status: 'unknown', seq: entry.fact.seq + 1, last_event_at: new Date().toISOString() }
        entry.turn.interrupt()
      }
      return { outcome: 'delivered', execution: copy(entry.fact) }
    },
  }
  function native(input: NativeTarget) {
    if (input.workspace_id !== managedWorkspaceId) runtimeError(404, 'not_found')
    target(input)
    const entry = entries.get(input.dispatch_key)
    if (!entry || entry.fact.execution_id !== input.execution_id || entry.fact.session_id !== input.session_id ||
      terminal(entry.fact) || entry.stopping || sessions.get(sdkSessionId(input.session_id)) !== entry) return undefined
    return entry
  }
  return {
    dispatch,
    port,
    // Trusted internal capability only; no new HTTP protocol. P2 must authenticate
    // the transport and bind all these fields before exposing this to Core.
    nativeResponses: {
      pending(input: NativeTarget) {
        const question = native(input)?.turn.pending
        return question?.requestId === input.request_id
          ? structuredClone({ requestId: question.requestId, questions: question.questions }) : null
      },
      respond(input: NativeTarget, responseId: string, answers: Record<string, string>): boolean {
        const entry = native(input)
        if (!entry) return false
        if (!responseId || Object.values(answers).some(value => typeof value !== 'string')) runtimeError(400, 'invalid_request')
        const key = JSON.stringify([input.execution_id, input.request_id])
        const fingerprint = JSON.stringify([responseId, Object.entries(answers).sort(([a], [b]) => a.localeCompare(b))])
        const previous = responses.get(key)
        if (previous !== undefined) {
          if (previous !== fingerprint) runtimeError(409, 'request_conflict')
          return true
        }
        if (entry.turn.pending?.requestId !== input.request_id || !entry.turn.pending.answer(answers)) return false
        responses.set(key, fingerprint)
        return true
      },
    },
  }
}
