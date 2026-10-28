import { expect, it } from 'vitest'
import type { PrepareExecutionInput } from '../../../../internal/types/managed-execution.js'
import { FakeError } from '../../test/fakes/control.js'
import { FakeExecution } from '../../test/fakes/execution.js'

const input: PrepareExecutionInput = {
  dispatch_key: 'durable-run-key',
  expected_runtime_instance_id: 'runtime-1',
  workspace_id: 'workspace-1',
  prompt: 'Run the task',
  caller: { actor_id: 'owner-1', service_id: 'teamwork' },
  owner: { owner_id: 'owner-1', owner_ref: 'task-1' },
}

// Replaces the historical T2 blocker witnesses with regression assertions. This
// models the required call order; it is not the still-missing RunLifecycle code.
it('both dispatch 503 histories are readable by the identity saved before dispatch', async () => {
  for (const accepted of [false, true]) {
    const execution = new FakeExecution()
    const prepared = await execution.prepare(input)
    const projection = {
      execution_id: prepared.id,
      session_id: prepared.session_id,
    }
    if (accepted) execution.loseNextAck = true
    else execution.dispatchScript.fails(new FakeError(503, 'runtime_unavailable'))
    await expect(
      execution.dispatch({ ...input, execution_id: projection.execution_id }),
    ).rejects.toMatchObject({ status: 503 })
    const current = await execution.get({
      execution_id: projection.execution_id,
      owner: input.owner,
    })
    expect(current).toMatchObject({
      id: projection.execution_id,
      session_id: projection.session_id,
      status: accepted ? 'running' : 'queued',
      send_state: accepted ? 'accepted' : 'not_sent',
    })
    expect(execution.dispatchScript.calls).toHaveLength(1)
    expect(execution.acceptedCount).toBe(accepted ? 1 : 0)
  }
})
it('cancel after failed dispatch fences late delivery without using dispatch for identity recovery', async () => {
  const execution = new FakeExecution()
  const prepared = await execution.prepare(input)
  execution.dispatchScript.fails(new FakeError(503, 'runtime_unavailable'))
  const dispatch = { ...input, execution_id: prepared.id }
  await expect(execution.dispatch(dispatch)).rejects.toMatchObject({
    status: 503,
  })
  const hold = execution.dispatchScript.hold()
  const delayed = execution.dispatch(dispatch)
  const rejected = expect(delayed).rejects.toMatchObject({ status: 409 })
  expect(
    await execution.interrupt({
      execution_id: prepared.id,
      owner: input.owner,
      dispatch_key: input.dispatch_key,
      expected_runtime_instance_id: 'runtime-1',
      request_id: 'cancel',
      reason: 'cancel',
    }),
  ).toMatchObject({ outcome: 'fenced' })
  hold.resolve()
  await rejected
  expect(execution.acceptedCount).toBe(0)
  expect(await execution.prepare(input)).toMatchObject({
    id: prepared.id,
    status: 'interrupted',
    send_state: 'fenced',
  })
})
it('prepare ACK loss followed by cancellation recovers identity without ever starting a turn', async () => {
  const execution = new FakeExecution()
  execution.loseNextPrepareAck = true
  await expect(execution.prepare(input)).rejects.toMatchObject({ status: 503 })
  // cancel intent may already be committed; re-entry is safe even then.
  const recovered = await execution.prepare(input)
  const stopped = await execution.interrupt({
    execution_id: recovered.id,
    owner: input.owner,
    dispatch_key: input.dispatch_key,
    expected_runtime_instance_id: 'runtime-1',
    request_id: 'cancel',
    reason: 'cancel',
  })
  expect(stopped.outcome).toBe('fenced')
  expect(await execution.prepare(input)).toEqual(stopped.execution)
  expect(execution.dispatchScript.calls).toHaveLength(0)
  expect(execution.acceptedCount).toBe(0)
})
