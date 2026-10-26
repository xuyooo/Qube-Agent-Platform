import { expect, it } from 'vitest'
import type { DispatchExecutionInput } from '../../../../internal/types/managed-execution.js'
import { FakeExecution } from '../fakes/execution.js'
import { executionContract } from './execution.contract.js'
import { runtimeInput } from './runtime.contract.js'

function input(): DispatchExecutionInput {
  const { execution_id: _id, ...value } = runtimeInput()
  return value
}
executionContract('FakeExecution', async () => ({
  execution: new FakeExecution(),
  input: input(),
  close: async () => {},
}))
it('deduplicates concurrent dispatch and checks permission before replay', async () => {
  const fake = new FakeExecution()
  const results = await Promise.all(Array.from({ length: 10 }, () => fake.dispatch(input())))
  expect(new Set(results.map((r) => r.id)).size).toBe(1)
  fake.revokeOwner('owner-1')
  await expect(fake.dispatch(input())).rejects.toMatchObject({ status: 404 })
  await expect(
    fake.get({ execution_id: results[0].id, owner: input().owner }),
  ).rejects.toMatchObject({ status: 404 })
})
it('records accepted execution when ACK is lost', async () => {
  const fake = new FakeExecution()
  fake.loseNextAck = true
  await expect(fake.dispatch(input())).rejects.toMatchObject({ status: 503 })
  expect((await fake.dispatch(input())).id).toBe('execution-1')
})
it('delivers out-of-order duplicate hooks without regressing persisted state', async () => {
  const fake = new FakeExecution()
  const fact = await fake.dispatch(input())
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
  const fact = await fake.dispatch(input())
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
    fake.resolve({ ...request, resolution: { ...request.resolution, outcome: 'succeeded' } }),
  ).rejects.toMatchObject({ status: 409 })
})
it('late interrupt cannot affect a newer run in the same session', async () => {
  const fake = new FakeExecution()
  const fact = await fake.dispatch(input())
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
  const next = await fake.dispatch({ ...input(), dispatch_key: 'next' })
  hold.resolve()
  expect((await stop).outcome).toBe('ended')
  expect((await fake.get({ execution_id: next.id, owner: next.owner }))?.status).toBe('running')
})
it('respond resumes only the original question and turn, with replay authorization', async () => {
  const fake = new FakeExecution()
  const fact = await fake.dispatch(input())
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
