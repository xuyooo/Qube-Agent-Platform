import * as E from '../../../../internal/types/managed-execution.js'
import type { Clock } from '../../server/ports.js'
import { FakeClock } from './clock.js'
import { FakeError, Script } from './control.js'

/** Core-port fake, independent of FakeRuntime: consumers explicitly drive facts. */
export class FakeExecution implements E.ExecutionPort {
  private facts = new Map<string, E.ManagedExecution>()
  private inputs = new Map<string, E.DispatchExecutionInput>()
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
  async dispatch(raw: E.DispatchExecutionInput): Promise<E.ManagedExecution> {
    const input = E.DispatchExecutionInputSchema.parse(raw)
    await this.dispatchScript.invoke(input)
    this.authorize(input.owner)
    const old = [...this.facts.values()].find((f) => f.dispatch_key === input.dispatch_key)
    if (old) {
      this.authorize(input.owner, old)
      if (JSON.stringify(this.inputs.get(old.id)) !== JSON.stringify(input))
        throw new FakeError(409, 'dispatch_conflict')
      return structuredClone(old)
    }
    if (input.expected_runtime_instance_id !== this.instanceId)
      throw new FakeError(412, 'runtime_instance_mismatch')
    if (
      input.session_id &&
      [...this.facts.values()].some(
        (f) =>
          f.session_id === input.session_id &&
          E.ACTIVE_EXECUTION_STATUSES.some((s) => s === f.status),
      )
    )
      throw new FakeError(409, 'session_owned')
    const id = `execution-${++this.counter}`
    const fact = E.ManagedExecutionSchema.parse({
      id,
      dispatch_key: input.dispatch_key,
      workspace_id: input.workspace_id,
      runtime_instance_id: this.instanceId,
      session_id: input.session_id ?? `session-${id}`,
      owner: input.owner,
      status: 'running',
      send_state: 'accepted',
      last_seq: 1,
      failure: null,
      resolution: null,
      result: null,
      usage: null,
      created_at: this.clock.now().toISOString(),
      started_at: this.clock.now().toISOString(),
      ended_at: null,
      last_event_at: this.clock.now().toISOString(),
    })
    this.facts.set(id, fact)
    this.inputs.set(id, structuredClone(input))
    this.notify(fact)
    if (this.loseNextAck) {
      this.loseNextAck = false
      throw new FakeError(503, 'runtime_unavailable')
    }
    return structuredClone(fact)
  }
  async get(raw: E.GetExecutionInput) {
    const input = E.GetExecutionInputSchema.parse(raw)
    const fact = this.facts.get(input.execution_id)
    this.authorize(input.owner, fact)
    return structuredClone(fact ?? null)
  }
  async interrupt(raw: E.InterruptExecutionInput): Promise<E.InterruptExecutionOutcome> {
    const input = E.InterruptExecutionInputSchema.parse(raw)
    await this.interruptScript.invoke(input)
    const fact = this.required(input)
    if (
      fact.runtime_instance_id !== input.expected_runtime_instance_id ||
      fact.dispatch_key !== input.dispatch_key
    )
      return { outcome: 'execution_mismatch', execution: structuredClone(fact) }
    if (E.TERMINAL_EXECUTION_STATUSES.some((s) => s === fact.status))
      return { outcome: 'ended', execution: structuredClone(fact) }
    if (fact.status === 'unknown') return { outcome: 'unknown', execution: structuredClone(fact) }
    if (this.interruptDeliveredOnly)
      return { outcome: 'delivered', execution: structuredClone(fact) }
    return { outcome: 'interrupted', execution: this.emit(fact.id, { status: 'interrupted' }) }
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
    return this.emit(fact.id, { status: input.resolution.outcome, resolution: input.resolution })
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
