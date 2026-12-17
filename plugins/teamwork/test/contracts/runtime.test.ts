import { expect, it } from 'vitest'
import {
  ManagedExecutionErrorSchema,
  RuntimeExecutionFactSchema,
  RuntimeFenceOutcomeSchema,
  RuntimeInterruptOutcomeSchema,
} from '../../../../internal/types/managed-execution.js'
import { FakeRuntime } from '../fakes/runtime.js'
import { runtimeContract, runtimeInput } from './runtime.contract.js'

const target = () => ({ dispatch_key: 'key-1', expected_runtime_instance_id: 'runtime-1' })
const interrupt = () => ({ ...target(), execution_id: 'exec-1', request_id: 'stop' })

runtimeContract('FakeRuntime', async () => {
  const runtime = new FakeRuntime()
  return { runtime, instanceId: runtime.instanceId, close: async () => {} }
})

it('retains accepted fact after ACK loss; restart and eviction never authorize replay', async () => {
  const runtime = new FakeRuntime()
  runtime.loseNextAck = true
  await expect(runtime.dispatch(runtimeInput())).rejects.toMatchObject({ status: 503 })
  expect((await runtime.lookup(target())).outcome).toBe('found')
  await runtime.dispatch(runtimeInput())
  expect(runtime.acceptedCount).toBe(1)
  runtime.forget('key-1')
  expect((await runtime.fence(target())).outcome).toBe('not_authoritative')
  await expect(runtime.dispatch(runtimeInput())).rejects.toMatchObject({ status: 409 })
  runtime.restart()
  await expect(runtime.lookup(target())).rejects.toMatchObject({ status: 412 })
})
it('late interrupt targets the old execution after the next turn starts', async () => {
  const runtime = new FakeRuntime()
  const old = await runtime.dispatch(runtimeInput())
  const hold = runtime.beforeInterrupt.hold()
  const stop = runtime.interrupt(interrupt())
  runtime.emit(old.dispatch_key, { status: 'succeeded' })
  const next = await runtime.dispatch(runtimeInput({ execution_id: 'next', dispatch_key: 'next' }))
  hold.resolve()
  expect((await stop).outcome).toBe('ended')
  expect(await runtime.lookup({ ...target(), dispatch_key: 'next' })).toEqual({
    outcome: 'found',
    execution: next,
  })
})
it('fence wins against a delayed dispatch', async () => {
  const runtime = new FakeRuntime()
  const hold = runtime.beforeDispatch.hold()
  const dispatch = runtime.dispatch(runtimeInput())
  await runtime.fence(target())
  hold.resolve()
  await expect(dispatch).rejects.toMatchObject({ status: 409 })
  expect(runtime.acceptedCount).toBe(0)
})
it('delivered is not stopped and terminal facts absorb stale events', async () => {
  const runtime = new FakeRuntime()
  await runtime.dispatch(runtimeInput())
  runtime.interruptDeliveredOnly = true
  expect((await runtime.interrupt(interrupt())).outcome).toBe('delivered')
  const final = runtime.emit('key-1', { status: 'succeeded', seq: 4 })
  expect(runtime.emit('key-1', { status: 'running', seq: 3 })).toEqual(final)
  expect(runtime.emit('key-1', { status: 'running', seq: 5 })).toEqual(final)
})
it('HTTP routes enforce authentication, schema, path/body identity and 412', async () => {
  const runtime = new FakeRuntime()
  const request = (path: string, method = 'GET', body?: object) =>
    runtime.fetch(
      new Request(`http://fake${path}`, {
        method,
        headers: { authorization: `Bearer ${runtime.token}`, 'content-type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
      }),
    )
  expect((await runtime.fetch(new Request('http://fake/chat', { method: 'POST' }))).status).toBe(
    404,
  )
  expect((await request('/executions/capabilities')).status).toBe(200)
  const missing = await request('/executions/key-1?expected_runtime_instance_id=runtime-1')
  expect(missing.status).toBe(404)
  expect(await missing.json()).toEqual({ outcome: 'not_found', authoritative: false })
  expect(
    (
      await request('/executions/other/fence', 'POST', {
        dispatch_key: 'key-1',
        expected_runtime_instance_id: 'runtime-1',
      })
    ).status,
  ).toBe(400)
  const mismatch = await request(
    '/chat',
    'POST',
    runtimeInput({ expected_runtime_instance_id: 'wrong' }),
  )
  expect(mismatch.status).toBe(412)
  ManagedExecutionErrorSchema.parse(await mismatch.json())
  expect(runtime.acceptedCount).toBe(0)
  RuntimeExecutionFactSchema.parse(await (await request('/chat', 'POST', runtimeInput())).json())
  RuntimeFenceOutcomeSchema.parse(
    await (
      await request('/executions/key-1/fence', 'POST', {
        dispatch_key: 'key-1',
        expected_runtime_instance_id: 'runtime-1',
      })
    ).json(),
  )
  RuntimeInterruptOutcomeSchema.parse(
    await (
      await request('/executions/key-1/interrupt', 'POST', {
        dispatch_key: 'key-1',
        execution_id: 'exec-1',
        expected_runtime_instance_id: 'runtime-1',
        request_id: 'stop',
      })
    ).json(),
  )
})
it('serves real loopback HTTP and closes cleanly', async () => {
  const runtime = new FakeRuntime()
  const server = await runtime.listen()
  try {
    const response = await fetch(`${server.url}/chat`, {
      method: 'POST',
      headers: { authorization: `Bearer ${runtime.token}`, 'content-type': 'application/json' },
      body: JSON.stringify(runtimeInput()),
    })
    expect(response.status).toBe(200)
    RuntimeExecutionFactSchema.parse(await response.json())
  } finally {
    await server.close()
  }
})
