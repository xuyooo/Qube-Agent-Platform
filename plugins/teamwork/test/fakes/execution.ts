import * as E from '../../../../internal/types/managed-execution.js'
import type { Clock } from '../../server/ports.js'
import { FakeClock } from './clock.js'
import { FakeError, Script } from './control.js'

/** Core-port fake, independent of FakeRuntime: consumers explicitly drive facts. */
export class FakeExecution implements E.ExecutionPort {
  private facts = new Map<string, E.ManagedExecution>()
  private inputs = new Map<string, string>()
  private sessions = new Map<string, { owner: E.ExecutionOwner; workspace: string }>()
  readonly prepareScript = new Script<[E.PrepareExecutionInput], void>(() => {})
  readonly afterPrepare = new Script<[E.PreparedExecution], void>(() => {})
  loseNextPrepareAck = false
  acceptedCount = 0
  private listeners = new Set<{
    input: E.ExecutionSubscriptionInput
    listener: E.ExecutionFactListener
  }>()
  private revoked = new Set<string>()
  private answers = new Map<string, E.RespondExecutionInput>()
  private questions = new Map<string, string>()
  readonly dispatchScript = new Script<[E.DispatchExecutionInput], void>(() => {})
  readonly interruptScript = new Script<[E.InterruptExecutionInput], void>(() => {})
  loseNextAck = false
  interruptDeliveredOnly = false
  instanceId = 'runtime-1'
  private counter = 0
  private sessionCounter = 0
  constructor(readonly clock: Clock = new FakeClock()) {}
  revokeOwner(owner: string) {
    this.revoked.add(owner)
  }
  restoreOwner(owner: string) {
    this.revoked.delete(owner)
  }
  private authorize(owner: E.ExecutionOwner, fact?: E.ManagedExecution) {
    if (
      this.revoked.has(owner.owner_id) ||
      (fact && (owner.owner_id !== fact.owner.owner_id || owner.owner_ref !== fact.owner.owner_ref))
    )
      throw new FakeError(404, 'not_found')
  }
  private required(input: E.GetExecutionInput) {
    const fact = this.facts.get(input.execution_id)
    this.authorize(input.owner, fact)
    if (!fact) throw new FakeError(404, 'not_found')
    return fact
  }
  // Schema contains only scalar fields and two fixed identity objects. This tuple
  // fingerprints every field without depending on caller object property order.
  private fingerprint(input: E.PrepareExecutionInput) {
    return JSON.stringify([
      input.dispatch_key,
      input.expected_runtime_instance_id,
      input.workspace_id,
      input.session_id ?? null,
      input.prompt,
      input.caller.actor_id,
      input.caller.service_id,
      input.owner.owner_id,
      input.owner.owner_ref,
    ])
  }
  private sessionOwner(input: E.PrepareExecutionInput, sessionId: string) {
    const session = this.sessions.get(sessionId)
    if (
      session &&
      (session.owner.owner_id !== input.owner.owner_id ||
        session.owner.owner_ref !== input.owner.owner_ref ||
        session.workspace !== input.workspace_id)
    )
      throw new FakeError(409, 'session_owned')
  }
  async prepare(raw: E.PrepareExecutionInput): Promise<E.PreparedExecution> {
    const input = E.PrepareExecutionInputSchema.parse(raw)
    this.authorize(
      input.owner,
      [...this.facts.values()].find((f) => f.dispatch_key === input.dispatch_key),
    )
    await this.prepareScript.invoke(input)
    this.authorize(input.owner)
    const old = [...this.facts.values()].find((f) => f.dispatch_key === input.dispatch_key)
    if (old) {
      this.authorize(input.owner, old)
      if (this.inputs.get(old.id) !== this.fingerprint(input))
        throw new FakeError(409, 'dispatch_conflict')
      return E.PreparedExecutionSchema.parse(old)
    }
    if (input.expected_runtime_instance_id !== this.instanceId)
      throw new FakeError(412, 'runtime_instance_mismatch')
    if (input.session_id) this.sessionOwner(input, input.session_id)
    const id = `execution-${++this.counter}`
    let sessionId = input.session_id
    if (!sessionId) {
      do {
        sessionId = `session-${++this.sessionCounter}`
      } while (this.sessions.has(sessionId))
    }
    const fact = E.PreparedExecutionSchema.parse({
      id,
      dispatch_key: input.dispatch_key,
      workspace_id: input.workspace_id,
      runtime_instance_id: this.instanceId,
      session_id: sessionId,
      owner: input.owner,
      status: 'queued',
      send_state: 'not_sent',
      last_seq: 0,
      failure: null,
      resolution: null,
      result: null,
      usage: null,
      created_at: this.clock.now().toISOString(),
      started_at: null,
      ended_at: null,
      last_event_at: null,
    })
    // Registration and session identity ownership are atomic, but no running claim.
    this.facts.set(id, fact)
    this.inputs.set(id, this.fingerprint(input))
    this.sessions.set(fact.session_id, {
      owner: structuredClone(input.owner),
      workspace: input.workspace_id,
    })
    this.notify(fact)
    await this.afterPrepare.invoke(structuredClone(fact))
    this.authorize(input.owner, fact)
    if (this.loseNextPrepareAck) {
      this.loseNextPrepareAck = false
      throw new FakeError(503, 'runtime_unavailable')
    }
    return E.PreparedExecutionSchema.parse(this.facts.get(id))
  }
  async dispatch(raw: E.DispatchExecutionInput): Promise<E.ManagedExecution> {
    const input = E.DispatchExecutionInputSchema.parse(raw)
    this.required(input)
    await this.dispatchScript.invoke(input)
    const fact = this.required(input)
    if (this.inputs.get(fact.id) !== this.fingerprint(input))
      throw new FakeError(409, 'dispatch_conflict')
    if (fact.send_state === 'fenced') throw new FakeError(409, 'execution_conflict')
    if (
      E.TERMINAL_EXECUTION_STATUSES.some((s) => s === fact.status) ||
      fact.send_state !== 'not_sent'
    )
      return structuredClone(fact)
    if (input.expected_runtime_instance_id !== this.instanceId)
      throw new FakeError(412, 'runtime_instance_mismatch')
    this.sessionOwner(input, E.PreparedExecutionSchema.parse(fact).session_id)
    if (
      [...this.facts.values()].some(
        (other) =>
          other.id !== fact.id &&
          other.session_id === fact.session_id &&
          other.send_state !== 'not_sent' &&
          E.ACTIVE_EXECUTION_STATUSES.some((s) => s === other.status),
      )
    )
      throw new FakeError(409, 'session_owned')
    // No await between checking fence/claim and admission: interrupt competes at
    // this boundary. P1 must implement this using durable atomic coordination.
    this.acceptedCount++
    const accepted = this.emit(fact.id, {
      status: 'running',
      send_state: 'accepted',
      started_at: this.clock.now().toISOString(),
    })
    if (this.loseNextAck) {
      this.loseNextAck = false
      throw new FakeError(503, 'runtime_unavailable')
    }
    return accepted
  }
  async get(raw: E.GetExecutionInput) {
    const input = E.GetExecutionInputSchema.parse(raw)
    const fact = this.facts.get(input.execution_id)
    this.authorize(input.owner, fact)
    return structuredClone(fact ?? null)
  }
  async interrupt(raw: E.InterruptExecutionInput): Promise<E.InterruptExecutionOutcome> {
    const input = E.InterruptExecutionInputSchema.parse(raw)
    this.required(input)
    await this.interruptScript.invoke(input)
    const fact = this.required(input)
    if (
      fact.runtime_instance_id !== input.expected_runtime_instance_id ||
      fact.dispatch_key !== input.dispatch_key
    )
      return {
        outcome: 'execution_mismatch',
        execution: structuredClone(fact),
      }
    if (E.TERMINAL_EXECUTION_STATUSES.some((s) => s === fact.status))
      return { outcome: 'ended', execution: structuredClone(fact) }
    if (fact.send_state === 'not_sent')
      return {
        outcome: 'fenced',
        execution: this.emit(fact.id, {
          status: 'interrupted',
          send_state: 'fenced',
        }),
      }
    if (fact.status === 'unknown') return { outcome: 'unknown', execution: structuredClone(fact) }
    if (this.interruptDeliveredOnly)
      return {
        outcome: 'delivered',
        execution: this.emit(fact.id, {
          status: 'unknown',
          send_state: 'unknown',
        }),
      }
    return {
      outcome: 'interrupted',
      execution: this.emit(fact.id, { status: 'interrupted' }),
    }
  }
  async resolve(raw: E.ResolveExecutionInput) {
    const input = E.ResolveExecutionInputSchema.parse(raw)
    const fact = this.required(input)
    if (fact.resolution?.request_id === input.resolution.request_id) {
      if (JSON.stringify(fact.resolution) !== JSON.stringify(input.resolution))
        throw new FakeError(409, 'request_conflict')
      return structuredClone(fact)
    }
    if (fact.status !== 'unknown' || fact.last_seq !== input.expected_seq)
      throw new FakeError(409, 'execution_conflict')
    return this.emit(fact.id, {
      status: input.resolution.outcome,
      resolution: input.resolution,
    })
  }
  ask(executionId: string, requestId: string) {
    this.questions.set(executionId, requestId)
    return this.emit(executionId, { status: 'waiting_input' })
  }
  async respond(raw: E.RespondExecutionInput) {
    const input = E.RespondExecutionInputSchema.parse(raw)
    const fact = this.required(input)
    const key = JSON.stringify([input.execution_id, input.response_id])
    const old = this.answers.get(key)
    if (old) {
      if (JSON.stringify(old) !== JSON.stringify(input))
        throw new FakeError(409, 'request_conflict')
      return structuredClone(fact)
    }
    if (
      fact.status !== 'waiting_input' ||
      fact.session_id !== input.session_id ||
      this.questions.get(fact.id) !== input.request_id
    )
      throw new FakeError(409, 'execution_conflict')
    this.answers.set(key, structuredClone(input))
    this.questions.delete(fact.id)
    return this.emit(fact.id, { status: 'running' })
  }
  async subscribe(raw: E.ExecutionSubscriptionInput, listener: E.ExecutionFactListener) {
    const input = E.ExecutionSubscriptionInputSchema.parse(raw)
    const fact = this.required(input)
    const subscription = { input: structuredClone(input), listener }
    this.listeners.add(subscription)
    if (fact.last_seq > input.after_seq) listener(structuredClone(fact))
    return () => {
      this.listeners.delete(subscription)
    }
  }
  /** Transport fault injection can send stale/duplicate hooks without corrupting stored truth. */
  deliver(fact: E.ManagedExecution) {
    this.notify(E.ManagedExecutionSchema.parse(fact))
  }
  private notify(fact: E.ManagedExecution) {
    for (const s of this.listeners)
      if (
        s.input.execution_id === fact.id &&
        fact.last_seq > s.input.after_seq &&
        !this.revoked.has(s.input.owner.owner_id)
      )
        s.listener(structuredClone(fact))
  }
  emit(id: string, patch: Partial<E.ManagedExecution>) {
    const old = this.facts.get(id)
    if (!old) throw new Error('Unknown execution')
    if (
      E.TERMINAL_EXECUTION_STATUSES.some((s) => s === old.status) ||
      (patch.last_seq !== undefined && patch.last_seq <= old.last_seq)
    )
      return structuredClone(old)
    const fact = E.ManagedExecutionSchema.parse({
      ...old,
      ...patch,
      id: old.id,
      dispatch_key: old.dispatch_key,
      owner: old.owner,
      workspace_id: old.workspace_id,
      session_id: old.session_id,
      runtime_instance_id: old.runtime_instance_id,
      last_seq: patch.last_seq ?? old.last_seq + 1,
      last_event_at: this.clock.now().toISOString(),
      ended_at:
        patch.status && E.TERMINAL_EXECUTION_STATUSES.some((s) => s === patch.status)
          ? this.clock.now().toISOString()
          : old.ended_at,
    })
    this.facts.set(id, fact)
    this.notify(fact)
    return structuredClone(fact)
  }
}
