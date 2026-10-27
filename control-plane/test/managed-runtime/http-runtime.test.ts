import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type * as E from '../../../internal/types/managed-execution.js'
import {
  runtimeContract,
  runtimeInput,
} from '../../../plugins/teamwork/test/contracts/runtime.contract.js'
import { deferred } from '../../../plugins/teamwork/test/fakes/control.js'
import { FakeRuntime } from '../../../plugins/teamwork/test/fakes/runtime.js'
import { HttpRuntime } from './http-runtime.js'

runtimeContract('F1 FakeRuntime over loopback HTTP', async () => {
  const fake = new FakeRuntime()
  const server = await fake.listen()
  return {
    runtime: new HttpRuntime(server.url, fake.token),
    instanceId: fake.instanceId,
    close: server.close,
  }
})

describe('E: HTTP fault windows (F1 fake, not Core acceptance)', () => {
  let fake: FakeRuntime
  let server: Awaited<ReturnType<FakeRuntime['listen']>>
  let http: HttpRuntime
  const target = (key = 'key-1') => ({
    dispatch_key: key,
    expected_runtime_instance_id: 'runtime-1',
  })
  const stop = () => ({ ...target(), execution_id: 'exec-1', request_id: 'stop-1' })
  beforeEach(async () => {
    fake = new FakeRuntime()
    server = await fake.listen()
    http = new HttpRuntime(server.url, fake.token)
  })
  afterEach(async () => {
    await server?.close()
  })

  it('checks capabilities and counts one actual acceptance for ten concurrent requests', async () => {
    expect(await http.capabilities()).toMatchObject({
      protocol_major: 1,
      dispatch_deduplication: true,
      execution_lookup: true,
      atomic_fence: true,
      targeted_interrupt: true,
    })
    await Promise.all(Array.from({ length: 10 }, () => http.dispatch(runtimeInput())))
    expect(fake.acceptedCount).toBe(1)
  })
  it('rejects wrong instance on every target operation without side effects', async () => {
    const wrong = { ...target(), expected_runtime_instance_id: 'wrong' }
    await expect(
      http.dispatch(runtimeInput({ expected_runtime_instance_id: 'wrong' })),
    ).rejects.toMatchObject({ status: 412 })
    await expect(http.lookup(wrong)).rejects.toMatchObject({ status: 412 })
    await expect(http.fence(wrong)).rejects.toMatchObject({ status: 412 })
    await expect(http.interrupt({ ...stop(), ...wrong })).rejects.toMatchObject({ status: 412 })
    expect(fake.acceptedCount).toBe(0)
    expect(fake.fenced.size).toBe(0)
  })
  it('retains accepted work after ACK loss without automatic retry', async () => {
    fake.loseNextAck = true
    await expect(http.dispatch(runtimeInput())).rejects.toMatchObject({ status: 503 })
    expect(fake.calls.filter((c) => c.method === 'dispatch')).toHaveLength(1)
    const found = await http.lookup(target())
    expect(found.outcome).toBe('found')
    expect(await http.fence(target())).toMatchObject({ outcome: 'accepted' })
    await http.dispatch(runtimeInput()) // Explicit identical-key replay only.
    expect(fake.acceptedCount).toBe(1)
  })
  it('registry loss and restart give no permission to replay an unknown execution', async () => {
    await http.dispatch(runtimeInput())
    fake.forget('key-1')
    expect(await http.lookup(target())).toEqual({ outcome: 'not_found', authoritative: false })
    expect((await http.fence(target())).outcome).toBe('not_authoritative')
    fake.restart('runtime-2')
    await expect(http.lookup(target())).rejects.toMatchObject({ status: 412 })
    expect((await http.capabilities()).runtime_instance_id).toBe('runtime-2')
    expect(
      (await http.fence({ ...target(), expected_runtime_instance_id: 'runtime-2' })).outcome,
    ).toBe('not_authoritative')
    expect(fake.acceptedCount).toBe(1)
    expect(fake.calls.filter((c) => c.method === 'dispatch')).toHaveLength(1)
  })
  it('fence wins against a dispatch held before acceptance', async () => {
    const entered = deferred<void>()
    const release = deferred<void>()
    fake.beforeDispatch.next(() => {
      entered.resolve()
      return release.promise
    })
    const pending = http.dispatch(runtimeInput()).then(
      (value) => ({ value }),
      (error) => ({ error }),
    )
    await entered.promise
    try {
      expect((await http.fence(target())).outcome).toBe('fenced')
    } finally {
      release.resolve()
    }
    expect(await pending).toMatchObject({ error: { status: 409 } })
    expect(fake.acceptedCount).toBe(0)
    expect((await http.interrupt(stop())).outcome).toBe('fenced')
  })
  it('late interrupt does not touch the next turn on the same session', async () => {
    await http.dispatch(runtimeInput())
    const entered = deferred<void>()
    const release = deferred<void>()
    fake.beforeInterrupt.next(() => {
      entered.resolve()
      return release.promise
    })
    const pending = http.interrupt(stop())
    await entered.promise
    let next: E.RuntimeExecutionFact
    try {
      fake.emit('key-1', { status: 'succeeded' })
      next = await http.dispatch(runtimeInput({ dispatch_key: 'next', execution_id: 'next' }))
    } finally {
      release.resolve()
    }
    expect((await pending).outcome).toBe('ended')
    expect(await http.lookup(target('next'))).toEqual({ outcome: 'found', execution: next! })
  })
  it('delivered is not stopped; duplicate and out-of-order facts never regress a terminal', async () => {
    await http.dispatch(runtimeInput())
    fake.interruptDeliveredOnly = true
    expect(await http.interrupt(stop())).toMatchObject({
      outcome: 'delivered',
      execution: { status: 'running' },
    })
    fake.emit('key-1', { seq: 4, status: 'waiting_input' })
    fake.emit('key-1', { seq: 4, status: 'running' })
    fake.emit('key-1', { seq: 3, status: 'running' })
    expect(await http.lookup(target())).toMatchObject({
      execution: { seq: 4, status: 'waiting_input' },
    })
    const terminal = fake.emit('key-1', { seq: 5, status: 'succeeded' })
    for (const seq of [3, 5, 6]) fake.emit('key-1', { seq, status: 'running' })
    expect(await http.lookup(target())).toEqual({ outcome: 'found', execution: terminal })
  })
  it('does not interpret authentication 404 as lookup absence', async () => {
    const bad = new HttpRuntime(server.url, 'invalid')
    for (const call of [
      () => bad.capabilities(),
      () => bad.dispatch(runtimeInput()),
      () => bad.lookup(target()),
      () => bad.fence(target()),
      () => bad.interrupt(stop()),
    ])
      await expect(call()).rejects.toMatchObject({ status: 404, code: 'not_found' })
    expect(fake.acceptedCount).toBe(0)
  })
  it('encodes keys and preserves their identity across all routes', async () => {
    const key = 'key /?+#汉字'
    const fact = await http.dispatch(runtimeInput({ dispatch_key: key }))
    expect(await http.lookup(target(key))).toEqual({ outcome: 'found', execution: fact })
    expect((await http.fence(target(key))).outcome).toBe('accepted')
    expect((await http.interrupt({ ...stop(), dispatch_key: key })).outcome).toBe('interrupted')
  })
  it('does not retry a transport error after the server accepted work', async () => {
    let calls = 0
    const transport: typeof fetch = async (url, init) => {
      calls++
      const response = await fetch(url, init)
      await response.arrayBuffer()
      throw new TypeError('simulated lost response')
    }
    await expect(
      new HttpRuntime(server.url, fake.token, 1000, transport).dispatch(runtimeInput()),
    ).rejects.toThrow('lost response')
    expect(calls).toBe(1)
    expect(fake.acceptedCount).toBe(1)
    expect(await http.lookup(target())).toMatchObject({ outcome: 'found' })
  })
  it('aborts a held HTTP request without assuming it was never accepted', async () => {
    const entered = deferred<void>()
    const release = deferred<void>()
    fake.beforeDispatch.next(() => {
      entered.resolve()
      return release.promise
    })
    const pending = new HttpRuntime(server.url, fake.token, 100).dispatch(runtimeInput()).then(
      () => null,
      (error) => error,
    )
    await entered.promise
    try {
      expect(await pending).toMatchObject({ name: 'TimeoutError' })
    } finally {
      release.resolve()
    }
    await expect.poll(() => fake.acceptedCount).toBe(1)
    expect(await http.lookup(target())).toMatchObject({ outcome: 'found' })
  })
  it('retains terminal facts across 500 reproducible shuffled event sequences', async () => {
    for (let seed = 1; seed <= 500; seed++) {
      const key = `seed-${seed}`
      const input = runtimeInput({ dispatch_key: key, execution_id: key, session_id: key })
      await http.dispatch(input)
      let state = seed
      const trace = [2, 3, 4, 4, 5]
      for (let i = trace.length - 1; i > 0; i--) {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0
        const j = state % (i + 1)
        ;[trace[i], trace[j]] = [trace[j], trace[i]]
      }
      for (const seq of trace) fake.emit(key, { seq, status: 'waiting_input' })
      const terminal = fake.emit(key, { seq: 6, status: 'succeeded' })
      for (const seq of [...trace, 6, 7]) fake.emit(key, { seq, status: 'running' })
      expect(await http.lookup(target(key)), `seed=${seed}; trace=${trace.join(',')}`).toEqual({
        outcome: 'found',
        execution: terminal,
      })
    }
  }, 30_000)
})

describe('HTTP adapter rejects invalid evidence', () => {
  it.each([
    [404, { outcome: 'not_found', authoritative: true }],
    [412, { status: 409, code: 'execution_conflict', message: 'bad' }],
    [200, { outcome: 'not_found', authoritative: true }],
    [200, { outcome: 'not_found', authoritative: false }],
  ])('rejects status %s with invalid wire body', async (status, body) => {
    const transport: typeof fetch = async () => Response.json(body, { status })
    const http = new HttpRuntime('http://test', 'token', 500, transport)
    await expect(
      http.lookup({ dispatch_key: 'k', expected_runtime_instance_id: 'r' }),
    ).rejects.toThrow()
  })
  it('rejects a schema-valid fact for the wrong execution', async () => {
    const fake = new FakeRuntime()
    const fact = await fake.dispatch(runtimeInput())
    const transport: typeof fetch = async () => Response.json({ ...fact, execution_id: 'wrong' })
    await expect(
      new HttpRuntime('http://test', 'token', 500, transport).dispatch(runtimeInput()),
    ).rejects.toThrow('identity mismatch')
  })
})
