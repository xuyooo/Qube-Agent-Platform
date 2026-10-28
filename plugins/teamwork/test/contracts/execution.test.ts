import { expect, it } from 'vitest'
import type { PrepareExecutionInput } from '../../../../internal/types/managed-execution.js'
import { FakeError } from '../fakes/control.js'
import { FakeExecution } from '../fakes/execution.js'
import { executionContract } from './execution.contract.js'
import { runtimeInput } from './runtime.contract.js'

function input(): PrepareExecutionInput {
  const { execution_id: _id, ...value } = runtimeInput()
  return value
}
async function start(fake: FakeExecution, request = input()) {
  const prepared = await fake.prepare(request)
  return fake.dispatch({ ...request, execution_id: prepared.id })
}
executionContract('FakeExecution', async () => ({
  execution: new FakeExecution(),
  input: input(),
  close: async () => {},
}))
it('deduplicates concurrent dispatch and checks permission before replay', async () => {
  const fake = new FakeExecution()
  const results = await Promise.all(Array.from({ length: 10 }, () => start(fake)))
  expect(new Set(results.map((r) => r.id)).size).toBe(1)
  fake.revokeOwner('owner-1')
  await expect(start(fake)).rejects.toMatchObject({ status: 404 })
  await expect(
    fake.get({ execution_id: results[0].id, owner: input().owner }),
  ).rejects.toMatchObject({ status: 404 })
})
it('records accepted execution when ACK is lost', async () => {
  const fake = new FakeExecution()
  const prepared = await fake.prepare(input())
  fake.loseNextAck = true
  await expect(fake.dispatch({ ...input(), execution_id: prepared.id })).rejects.toMatchObject({
    status: 503,
  })
  expect(await fake.get({ execution_id: prepared.id, owner: prepared.owner })).toMatchObject({
    status: 'running',
  })
  expect(fake.dispatchScript.calls).toHaveLength(1)
})
it('delivers out-of-order duplicate hooks without regressing persisted state', async () => {
  const fake = new FakeExecution()
  const fact = await start(fake)
  const seq: number[] = []
  const unsubscribe = await fake.subscribe(
    { execution_id: fact.id, owner: fact.owner, after_seq: 0 },
    (e) => seq.push(e.last_seq),
  )
  const end = fake.emit(fact.id, { status: 'succeeded', last_seq: 3 })
  fake.deliver(fact)
  fake.deliver(end)
  expect(seq).toEqual([1, 3, 1, 3])
  expect(fake.emit(fact.id, { status: 'running', last_seq: 4 })).toEqual(end)
  unsubscribe()
  fake.deliver(end)
  expect(seq).toHaveLength(4)
})
it('unknown resolution requires evidence, current sequence and idempotent request', async () => {
  const fake = new FakeExecution()
  const fact = await start(fake)
  fake.emit(fact.id, { status: 'unknown' })
  const request = {
    execution_id: fact.id,
    owner: fact.owner,
    expected_seq: 2,
    resolution: {
      request_id: 'resolve',
      actor_id: 'owner-1',
      outcome: 'interrupted' as const,
      evidence: 'Runtime confirmed stopped',
      resolved_at: '2026-01-01T00:00:00.000Z',
    },
  }
  await expect(fake.resolve({ ...request, expected_seq: 1 })).rejects.toMatchObject({ status: 409 })
  const resolved = await fake.resolve(request)
  expect(resolved.status).toBe('interrupted')
  expect(await fake.resolve(request)).toEqual(resolved)
  await expect(
    fake.resolve({
      ...request,
      resolution: { ...request.resolution, outcome: 'succeeded' },
    }),
  ).rejects.toMatchObject({ status: 409 })
})
it('late interrupt cannot affect a newer run in the same session', async () => {
  const fake = new FakeExecution()
  const fact = await start(fake)
  const hold = fake.interruptScript.hold()
  const stop = fake.interrupt({
    execution_id: fact.id,
    owner: fact.owner,
    dispatch_key: fact.dispatch_key,
    expected_runtime_instance_id: 'runtime-1',
    request_id: 'stop',
    reason: 'cancel',
  })
  fake.emit(fact.id, { status: 'succeeded' })
  const next = await start(fake, { ...input(), dispatch_key: 'next' })
  hold.resolve()
  expect((await stop).outcome).toBe('ended')
  expect((await fake.get({ execution_id: next.id, owner: next.owner }))?.status).toBe('running')
})
it('respond resumes only the original question and turn, with replay authorization', async () => {
  const fake = new FakeExecution()
  const fact = await start(fake)
  fake.ask(fact.id, 'question')
  const answer = {
    execution_id: fact.id,
    owner: fact.owner,
    session_id: fact.session_id ?? '',
    request_id: 'question',
    response_id: 'reply',
    answer: 'yes',
  }
  await expect(fake.respond({ ...answer, session_id: 'wrong' })).rejects.toMatchObject({
    status: 409,
  })
  expect((await fake.respond(answer)).status).toBe('running')
  expect((await fake.respond(answer)).last_seq).toBe(3)
  fake.revokeOwner('owner-1')
  await expect(fake.respond(answer)).rejects.toMatchObject({ status: 404 })
})

it('prepare failure before registration and lost registration ACK are both safe to retry', async () => {
  for (const registered of [false, true]) {
    const fake = new FakeExecution()
    if (registered) fake.loseNextPrepareAck = true
    else fake.prepareScript.fails(new FakeError(503, 'runtime_unavailable'))
    await expect(fake.prepare(input())).rejects.toMatchObject({ status: 503 })
    const fact = await fake.prepare(input())
    expect(fact).toMatchObject({
      status: 'queued',
      send_state: 'not_sent',
      last_seq: 0,
    })
    expect(await fake.prepare(input())).toEqual(fact)
    expect(fake.acceptedCount).toBe(0)
    expect(fake.dispatchScript.calls).toHaveLength(0)
  }
})
it('prepare replay returns current truth after an ACK barrier, including a winning fence', async () => {
  const fake = new FakeExecution()
  const ack = fake.afterPrepare.hold()
  const pending = fake.prepare(input())
  // Registration runs before the ACK barrier; both calls serialize on the key.
  const recovered = await fake.prepare(input())
  const stopped = await fake.interrupt({
    execution_id: recovered.id,
    owner: recovered.owner,
    dispatch_key: recovered.dispatch_key,
    expected_runtime_instance_id: 'runtime-1',
    request_id: 'stop',
    reason: 'cancel',
  })
  ack.resolve()
  expect(await pending).toEqual(stopped.execution)
  expect(await fake.prepare(input())).toEqual(stopped.execution)
  expect(fake.acceptedCount).toBe(0)
})
it('revoked registration replay and authorization changes across barriers never admit a turn', async () => {
  const fake = new FakeExecution()
  const fact = await fake.prepare(input())
  const hold = fake.dispatchScript.hold()
  const pending = fake.dispatch({ ...input(), execution_id: fact.id })
  fake.revokeOwner(input().owner.owner_id)
  await expect(fake.prepare(input())).rejects.toMatchObject({ status: 404 })
  hold.resolve()
  await expect(pending).rejects.toMatchObject({ status: 404 })
  expect(fake.acceptedCount).toBe(0)
})
it.each(['cancel', 'dispatch'] as const)(
  '%s wins the controlled admission race',
  async (winner) => {
    const fake = new FakeExecution()
    const fact = await fake.prepare(input())
    const request = { ...input(), execution_id: fact.id }
    const cancel = {
      execution_id: fact.id,
      owner: fact.owner,
      dispatch_key: fact.dispatch_key,
      expected_runtime_instance_id: 'runtime-1',
      request_id: 'stop',
      reason: 'cancel',
    }
    if (winner === 'cancel') {
      const hold = fake.dispatchScript.hold()
      const pending = fake.dispatch(request)
      const assertion = expect(pending).rejects.toMatchObject({ status: 409 })
      expect((await fake.interrupt(cancel)).outcome).toBe('fenced')
      hold.resolve()
      await assertion
      expect(fake.acceptedCount).toBe(0)
    } else {
      const hold = fake.interruptScript.hold()
      const pending = fake.interrupt(cancel)
      await fake.dispatch(request)
      fake.interruptDeliveredOnly = true
      hold.resolve()
      expect(await pending).toMatchObject({
        outcome: 'delivered',
        execution: { status: 'unknown' },
      })
      expect(fake.acceptedCount).toBe(1)
      const replay = await fake.prepare(input())
      expect(replay).toMatchObject({
        id: fact.id,
        status: 'unknown',
        send_state: 'unknown',
      })
      expect(await fake.dispatch(request)).toEqual(replay)
      expect(fake.acceptedCount).toBe(1)
    }
  },
)
it('session identity is persistent but execution occupancy starts at dispatch and ends only on confirmed termination', async () => {
  const fake = new FakeExecution()
  const request = { ...input(), session_id: 'shared-session' }
  const a = await fake.prepare(request)
  const bInput = { ...request, dispatch_key: 'second' }
  const b = await fake.prepare(bInput)
  expect(a.session_id).toBe(b.session_id)
  expect(fake.acceptedCount).toBe(0)
  await expect(
    fake.prepare({
      ...request,
      dispatch_key: 'foreign',
      owner: { ...request.owner, owner_ref: 'other-task' },
    }),
  ).rejects.toMatchObject({ code: 'session_owned' })
  await expect(
    fake.prepare({
      ...request,
      dispatch_key: 'foreign-workspace',
      workspace_id: 'other',
    }),
  ).rejects.toMatchObject({ code: 'session_owned' })
  await fake.dispatch({ ...request, execution_id: a.id })
  fake.emit(a.id, { status: 'unknown', send_state: 'unknown' })
  await expect(fake.dispatch({ ...bInput, execution_id: b.id })).rejects.toMatchObject({
    code: 'session_owned',
  })
  const terminal = fake.emit(a.id, { status: 'interrupted' })
  expect(await fake.prepare(request)).toEqual(terminal)
  expect(fake.emit(a.id, { status: 'running', last_seq: 999 })).toEqual(terminal)
  expect(await fake.dispatch({ ...bInput, execution_id: b.id })).toMatchObject({
    status: 'running',
  })
  await expect(
    fake.prepare({
      ...request,
      dispatch_key: 'still-foreign',
      owner: { ...request.owner, owner_id: 'foreign' },
    }),
  ).rejects.toMatchObject({ code: 'session_owned' })
})
it('stale facts cannot rewind a prepared or dispatched identity', async () => {
  const fake = new FakeExecution()
  const prepared = await fake.prepare(input())
  const running = await fake.dispatch({
    ...input(),
    execution_id: prepared.id,
  })
  expect(fake.emit(prepared.id, { status: 'queued', last_seq: 0 })).toEqual(running)
  expect(await fake.prepare(input())).toEqual(running)
  const terminal = fake.emit(prepared.id, { status: 'succeeded' })
  expect(await fake.prepare(input())).toEqual(terminal)
  expect(await fake.dispatch({ ...input(), execution_id: prepared.id })).toEqual(terminal)
  expect(fake.acceptedCount).toBe(1)
})

it('dispatch ID cannot be swapped between registrations; instance drift does not erase prepared facts', async () => {
  const fake = new FakeExecution()
  const a = await fake.prepare(input())
  const b = await fake.prepare({ ...input(), dispatch_key: 'b' })
  await expect(fake.dispatch({ ...input(), execution_id: b.id })).rejects.toMatchObject({
    code: 'dispatch_conflict',
  })
  fake.instanceId = 'runtime-2'
  expect(await fake.prepare(input())).toEqual(a)
  await expect(fake.dispatch({ ...input(), execution_id: a.id })).rejects.toMatchObject({
    status: 412,
  })
  expect(fake.acceptedCount).toBe(0)
  expect(
    await fake.interrupt({
      execution_id: a.id,
      owner: a.owner,
      dispatch_key: a.dispatch_key,
      expected_runtime_instance_id: 'runtime-1',
      request_id: 'stop',
      reason: 'cancel',
    }),
  ).toMatchObject({ outcome: 'fenced' })
})
it('generated sessions do not overwrite an existing explicit identity', async () => {
  const fake = new FakeExecution()
  const owned = await fake.prepare({ ...input(), session_id: 'session-1' })
  const automatic = await fake.prepare({
    ...input(),
    dispatch_key: 'automatic',
    session_id: undefined,
    owner: { owner_ref: 'another-task', owner_id: 'another-owner' },
  })
  expect(automatic.session_id).not.toBe(owned.session_id)
  expect(await fake.prepare({ ...input(), session_id: 'session-1' })).toEqual(owned)
})

it('foreign owner is rejected before registration fault hooks or payload conflict replay', async () => {
  const fake = new FakeExecution()
  await fake.prepare(input())
  const calls = fake.prepareScript.calls.length
  fake.prepareScript.fails(new FakeError(503, 'runtime_unavailable'))
  await expect(
    fake.prepare({
      ...input(),
      prompt: 'changed',
      owner: { owner_id: 'foreign', owner_ref: 'foreign' },
    }),
  ).rejects.toMatchObject({ status: 404 })
  expect(fake.prepareScript.calls).toHaveLength(calls)
})
