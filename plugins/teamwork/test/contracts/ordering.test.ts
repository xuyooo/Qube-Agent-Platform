import { expect, it } from 'vitest'
import { FakeExecution } from '../fakes/execution.js'
import { FakeRuntime } from '../fakes/runtime.js'
import { runtimeInput } from './runtime.contract.js'

// Enumerated schedules validate the fake, not Q1's real domain property gate.
it('500 seeded dispatch/fence and interrupt/resolve schedules preserve identity and terminal facts', async () => {
  for (let seed = 0; seed < 500; seed++) {
    const trace: string[] = []
    try {
      const runtime = new FakeRuntime()
      const request = runtimeInput({
        dispatch_key: `key-${seed}`,
        execution_id: `exec-${seed}`,
      })
      const target = {
        dispatch_key: request.dispatch_key,
        expected_runtime_instance_id: 'runtime-1',
      }
      const hold = runtime.beforeDispatch.hold()
      const dispatch = runtime.dispatch(request)
      if (seed % 2 === 0) {
        trace.push('fence before accept')
        await runtime.fence(target)
        hold.resolve()
        await expect(dispatch).rejects.toMatchObject({ status: 409 })
        expect(runtime.acceptedCount).toBe(0)
      } else {
        trace.push('accept before fence')
        hold.resolve()
        const fact = await dispatch
        expect(await runtime.fence(target)).toMatchObject({
          outcome: 'accepted',
          execution: fact,
        })
        expect(runtime.acceptedCount).toBe(1)
      }
      const execution = new FakeExecution()
      const { execution_id: _id, ...input } = request
      const prepared = await execution.prepare(input)
      const first = await execution.dispatch({
        ...input,
        execution_id: prepared.id,
      })
      const stop = {
        execution_id: first.id,
        owner: first.owner,
        dispatch_key: first.dispatch_key,
        expected_runtime_instance_id: 'runtime-1',
        request_id: `stop-${seed}`,
        reason: 'cancel',
      }
      const barrier = execution.interruptScript.hold()
      const pending = execution.interrupt(stop)
      trace.push('interrupt held, enter unknown')
      execution.emit(first.id, { status: 'unknown', last_seq: 2 + seed })
      const outcome = (['succeeded', 'failed', 'interrupted'] as const)[seed % 3]
      if (seed % 5 === 0) {
        trace.push('interrupt delivered to unknown')
        barrier.resolve()
        expect((await pending).outcome).toBe('unknown')
      }
      trace.push(`resolve ${outcome}`)
      const final = await execution.resolve({
        execution_id: first.id,
        owner: first.owner,
        expected_seq: 2 + seed,
        resolution: {
          request_id: `resolve-${seed}`,
          actor_id: 'owner-1',
          outcome,
          evidence: 'Controlled fixture confirmation',
          resolved_at: '2026-01-01T00:00:00.000Z',
        },
      })
      if (seed % 5 !== 0) {
        barrier.resolve()
        expect((await pending).outcome).toBe('ended')
      }
      for (const seq of [seed + 1, seed + 2, seed + 4]) {
        trace.push(`late running seq ${seq}`)
        expect(execution.emit(first.id, { status: 'running', last_seq: seq })).toEqual(final)
      }
    } catch (error) {
      throw new Error(`seed=${seed}; trace=${JSON.stringify(trace)}`, {
        cause: error,
      })
    }
  }
})
