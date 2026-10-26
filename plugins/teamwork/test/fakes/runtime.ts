import { type Server, createServer } from 'node:http'
import { ZodError } from 'zod'
import * as E from '../../../../internal/types/managed-execution.js'
import type { Clock } from '../../server/ports.js'
import { FakeClock } from './clock.js'
import { FakeError, Script } from './control.js'

/** In-process HTTP fixture; listen() is opt-in and binds only loopback. */
export class FakeRuntime implements E.ManagedRuntimePort {
  readonly facts = new Map<string, E.RuntimeExecutionFact>()
  readonly calls: Array<{ method: string; key: string }> = []
  readonly beforeDispatch = new Script<[E.RuntimeDispatchInput], void>(() => {})
  readonly beforeInterrupt = new Script<[E.RuntimeInterruptInput], void>(() => {})
  readonly fenced = new Set<string>()
  readonly forgotten = new Set<string>()
  private inputs = new Map<string, E.RuntimeDispatchInput>()
  private permissions = new Set<string>()
  acceptedCount = 0
  loseNextAck = false
  interruptDeliveredOnly = false
  available = true
  constructor(
    public instanceId = 'runtime-1',
    readonly clock: Clock = new FakeClock(),
    readonly token = 'fake-runtime-token',
  ) {}
  revokeOwner(owner: string) {
    this.permissions.add(owner)
  }
  restart(instance = `${this.instanceId}-new`) {
    for (const key of this.facts.keys()) this.forgotten.add(key)
    this.facts.clear()
    this.inputs.clear()
    this.fenced.clear()
    this.instanceId = instance
  }
  forget(key: string) {
    this.facts.delete(key)
    this.inputs.delete(key)
    this.forgotten.add(key)
  }
  private target(input: E.RuntimeTarget) {
    if (!this.available) throw new FakeError(503, 'runtime_unavailable')
    if (input.expected_runtime_instance_id !== this.instanceId)
      throw new FakeError(412, 'runtime_instance_mismatch')
  }
  async capabilities(): Promise<E.ManagedRuntimeCapabilities> {
    return {
      runtime: 'claude-code',
      runtime_instance_id: this.instanceId,
      protocol_major: 1,
      dispatch_deduplication: true,
      execution_lookup: true,
      atomic_fence: true,
      targeted_interrupt: true,
    }
  }
  async dispatch(raw: E.RuntimeDispatchInput): Promise<E.RuntimeExecutionFact> {
    const input = E.RuntimeDispatchInputSchema.parse(raw)
    this.calls.push({ method: 'dispatch', key: input.dispatch_key })
    await this.beforeDispatch.invoke(input)
    this.target(input)
    if (this.permissions.has(input.owner.owner_id)) throw new FakeError(404, 'not_found')
    const existing = this.facts.get(input.dispatch_key)
    if (existing) {
      if (JSON.stringify(this.inputs.get(input.dispatch_key)) !== JSON.stringify(input))
        throw new FakeError(409, 'dispatch_conflict')
      return structuredClone(existing)
    }
    if (this.fenced.has(input.dispatch_key) || this.forgotten.has(input.dispatch_key))
      throw new FakeError(409, 'execution_conflict')
    const session = input.session_id ?? `session-${input.execution_id}`
    if (
      [...this.facts.values()].some(
        (f) =>
          f.execution_id === input.execution_id ||
          (f.session_id === session && E.ACTIVE_EXECUTION_STATUSES.some((s) => s === f.status)),
      )
    )
      throw new FakeError(409, 'session_owned')
    const fact = E.RuntimeExecutionFactSchema.parse({
      execution_id: input.execution_id,
      dispatch_key: input.dispatch_key,
      runtime_instance_id: this.instanceId,
      session_id: session,
      status: 'running',
      seq: 1,
      result: null,
      failure: null,
      usage: null,
      started_at: this.clock.now().toISOString(),
      ended_at: null,
      last_event_at: this.clock.now().toISOString(),
    })
    this.facts.set(input.dispatch_key, fact)
    this.inputs.set(input.dispatch_key, structuredClone(input))
    this.acceptedCount++
    if (this.loseNextAck) {
      this.loseNextAck = false
      throw new FakeError(503, 'runtime_unavailable', 'ACK lost after acceptance')
    }
    return structuredClone(fact)
  }
  async lookup(raw: E.RuntimeTarget): Promise<E.RuntimeLookupOutcome> {
    const input = E.RuntimeTargetSchema.parse(raw)
    this.target(input)
    const fact = this.facts.get(input.dispatch_key)
    return fact
      ? { outcome: 'found', execution: structuredClone(fact) }
      : { outcome: 'not_found', authoritative: false }
  }
  async fence(raw: E.RuntimeTarget): Promise<E.RuntimeFenceOutcome> {
    const input = E.RuntimeTargetSchema.parse(raw)
    this.target(input)
    const fact = this.facts.get(input.dispatch_key)
    if (fact) return { outcome: 'accepted', execution: structuredClone(fact) }
    if (this.forgotten.has(input.dispatch_key))
      return { outcome: 'not_authoritative', reason: 'registry entry lost' }
    this.fenced.add(input.dispatch_key)
    return {
      outcome: 'fenced',
      dispatch_key: input.dispatch_key,
      runtime_instance_id: this.instanceId,
    }
  }
  async interrupt(raw: E.RuntimeInterruptInput): Promise<E.RuntimeInterruptOutcome> {
    const input = E.RuntimeInterruptInputSchema.parse(raw)
    this.calls.push({ method: 'interrupt', key: input.dispatch_key })
    await this.beforeInterrupt.invoke(input)
    this.target(input)
    const fact = this.facts.get(input.dispatch_key)
    if (!fact) return { outcome: this.fenced.has(input.dispatch_key) ? 'fenced' : 'unknown' }
    if (fact.execution_id !== input.execution_id) return { outcome: 'execution_mismatch' }
    if (E.TERMINAL_EXECUTION_STATUSES.some((s) => s === fact.status))
      return E.RuntimeInterruptOutcomeSchema.parse({ outcome: 'ended', execution: fact })
    if (this.interruptDeliveredOnly)
      return { outcome: 'delivered', execution: structuredClone(fact) }
    return E.RuntimeInterruptOutcomeSchema.parse({
      outcome: 'interrupted',
      execution: this.emit(input.dispatch_key, { status: 'interrupted' }),
    })
  }
  emit(key: string, patch: Partial<E.RuntimeExecutionFact>): E.RuntimeExecutionFact {
    const old = this.facts.get(key)
    if (!old) throw new Error('Unknown runtime execution')
    if (
      E.TERMINAL_EXECUTION_STATUSES.some((s) => s === old.status) ||
      (patch.seq !== undefined && patch.seq <= old.seq)
    )
      return structuredClone(old)
    const fact = E.RuntimeExecutionFactSchema.parse({
      ...old,
      ...patch,
      execution_id: old.execution_id,
      dispatch_key: old.dispatch_key,
      runtime_instance_id: old.runtime_instance_id,
      session_id: old.session_id,
      seq: patch.seq ?? old.seq + 1,
      last_event_at: this.clock.now().toISOString(),
      ended_at:
        patch.status && E.TERMINAL_EXECUTION_STATUSES.some((s) => s === patch.status)
          ? this.clock.now().toISOString()
          : old.ended_at,
    })
    this.facts.set(key, fact)
    return structuredClone(fact)
  }
  async fetch(request: Request): Promise<Response> {
    if (request.headers.get('authorization') !== `Bearer ${this.token}`)
      return Response.json(
        { status: 404, code: 'not_found', message: 'not_found' },
        { status: 404 },
      )
    try {
      const url = new URL(request.url)
      if (url.pathname === '/executions/capabilities' && request.method === 'GET')
        return Response.json(await this.capabilities())
      if (url.pathname === '/chat' && request.method === 'POST')
        return Response.json(await this.dispatch(await request.json()))
      const match = /^\/executions\/([^/]+)(?:\/(fence|interrupt))?$/.exec(url.pathname)
      if (!match) throw new FakeError(404, 'not_found')
      const key = decodeURIComponent(match[1])
      if (!match[2] && request.method === 'GET') {
        const result = await this.lookup({
          dispatch_key: key,
          expected_runtime_instance_id: url.searchParams.get('expected_runtime_instance_id') ?? '',
        })
        return Response.json(result, { status: result.outcome === 'not_found' ? 404 : 200 })
      }
      if (request.method !== 'POST') throw new FakeError(404, 'not_found')
      const body = await request.json()
      const target = E.RuntimeTargetSchema.parse(
        match[2] === 'interrupt'
          ? {
              dispatch_key: body.dispatch_key,
              expected_runtime_instance_id: body.expected_runtime_instance_id,
            }
          : body,
      )
      if (target.dispatch_key !== key) throw new FakeError(400, 'invalid_request')
      if (match[2] === 'fence') return Response.json(await this.fence(target))
      if (match[2] === 'interrupt') return Response.json(await this.interrupt(body))
      throw new FakeError(404, 'not_found')
    } catch (error) {
      if (
        !(error instanceof FakeError || error instanceof ZodError || error instanceof SyntaxError)
      )
        throw error
      const e =
        error instanceof FakeError ? error : new FakeError(400, 'invalid_request', String(error))
      return Response.json(
        E.ManagedExecutionErrorSchema.parse({ status: e.status, code: e.code, message: e.message }),
        { status: e.status },
      )
    }
  }
  async listen(): Promise<{ url: string; close(): Promise<void> }> {
    const server: Server = createServer(async (req, res) => {
      try {
        const chunks: Buffer[] = []
        for await (const chunk of req) chunks.push(Buffer.from(chunk))
        const headers = new Headers()
        for (const [name, value] of Object.entries(req.headers)) {
          if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(',') : value)
        }
        const response = await this.fetch(
          new Request(`http://127.0.0.1${req.url}`, {
            method: req.method,
            headers,
            body: ['GET', 'HEAD'].includes(req.method ?? 'GET') ? undefined : Buffer.concat(chunks),
          }),
        )
        res.writeHead(response.status, Object.fromEntries(response.headers))
        res.end(Buffer.from(await response.arrayBuffer()))
      } catch {
        res.writeHead(500)
        res.end()
      }
    })
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', resolve)
    })
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('No HTTP address')
    return {
      url: `http://127.0.0.1:${address.port}`,
      close: () =>
        new Promise<void>((resolve, reject) => {
          server.close((error) => (error ? reject(error) : resolve()))
          server.closeAllConnections()
        }),
    }
  }
}
