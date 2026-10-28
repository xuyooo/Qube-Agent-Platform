import { expect, it } from 'vitest'
import {
  type DispatchExecutionInput,
  GetExecutionInputSchema,
} from '../../../../internal/types/managed-execution.js'
import { FakeError } from '../../test/fakes/control.js'
import { FakeExecution } from '../../test/fakes/execution.js'

const input: DispatchExecutionInput = {
  dispatch_key: 'durable-run-key',
  expected_runtime_instance_id: 'runtime-1',
  workspace_id: 'workspace-1',
  prompt: 'Run the task',
  caller: { actor_id: 'owner-1', service_id: 'teamwork' },
  owner: { owner_id: 'owner-1', owner_ref: 'task-1' },
}

it('the same dispatch error can mean rejected before acceptance or accepted with lost ACK', async () => {
  const before = new FakeExecution()
  const after = new FakeExecution()
  before.dispatchScript.fails(new FakeError(503, 'runtime_unavailable'))
  after.loseNextAck = true
  await expect(before.dispatch(input)).rejects.toMatchObject({
    status: 503,
    code: 'runtime_unavailable',
  })
  await expect(after.dispatch(input)).rejects.toMatchObject({
    status: 503,
    code: 'runtime_unavailable',
  })
  // White-box witness only: the fake's deterministic ID is NOT available to T2.
  const witness = { execution_id: 'execution-1', owner: input.owner }
  expect(await before.get(witness)).toBeNull()
  expect(await after.get(witness)).toMatchObject({ status: 'running' })
  // The only durable identity known to T2 cannot be passed to the read API.
  expect(
    GetExecutionInputSchema.safeParse({ dispatch_key: input.dispatch_key, owner: input.owner })
      .success,
  ).toBe(false)
})

it('re-dispatching to recover the identity may start execution after cancellation', async () => {
  const execution = new FakeExecution()
  execution.dispatchScript.fails(new FakeError(503, 'runtime_unavailable'))
  await expect(execution.dispatch(input)).rejects.toMatchObject({ status: 503 })
  // Imagine cancel commits here. Replaying dispatch is not a read-only recovery.
  expect(await execution.dispatch(input)).toMatchObject({ status: 'running' })
})
