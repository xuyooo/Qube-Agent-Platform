import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type {
  ManagedRuntimePort,
  RuntimeDispatchInput,
} from '../../../../internal/types/managed-execution.js'

export function runtimeInput(patch: Partial<RuntimeDispatchInput> = {}): RuntimeDispatchInput {
  return {
    dispatch_key: 'key-1',
    execution_id: 'exec-1',
    expected_runtime_instance_id: 'runtime-1',
    workspace_id: 'workspace-1',
    session_id: 'session-1',
    prompt: 'Task',
    caller: { actor_id: 'owner-1', service_id: 'core' },
    owner: { owner_id: 'owner-1', owner_ref: 'task-1' },
    ...patch,
  }
}

/** F2 can run the same behavior against an HTTP adapter; fault hooks remain separate. */
export function runtimeContract(
  name: string,
  setup: () => Promise<{ runtime: ManagedRuntimePort; instanceId: string; close(): Promise<void> }>,
) {
  describe(`${name}: shared managed runtime contract`, () => {
    let h: Awaited<ReturnType<typeof setup>>
    beforeEach(async () => {
      h = await setup()
    })
    afterEach(async () => {
      await h?.close()
    })
    const input = () => runtimeInput({ expected_runtime_instance_id: h.instanceId })
    const target = () => ({ dispatch_key: 'key-1', expected_runtime_instance_id: h.instanceId })
    it('deduplicates ten concurrent dispatches', async () => {
      const results = await Promise.all(
        Array.from({ length: 10 }, () => h.runtime.dispatch(input())),
      )
      expect(new Set(results.map((r) => r.execution_id)).size).toBe(1)
      expect(results.every((r) => r.seq === results[0].seq)).toBe(true)
    })
    it('rejects changed input for an existing key', async () => {
      await h.runtime.dispatch(input())
      await expect(h.runtime.dispatch({ ...input(), prompt: 'Changed' })).rejects.toMatchObject({
        status: 409,
      })
    })
    it('rejects wrong instance before accepting side effects', async () => {
      await expect(
        h.runtime.dispatch({ ...input(), expected_runtime_instance_id: 'wrong' }),
      ).rejects.toMatchObject({ status: 412 })
      expect(await h.runtime.lookup(target())).toEqual({
        outcome: 'not_found',
        authoritative: false,
      })
    })
    it('404 lookup is not authoritative proof', async () => {
      expect(await h.runtime.lookup(target())).toEqual({
        outcome: 'not_found',
        authoritative: false,
      })
    })
    it('fences before acceptance and cannot dispatch that key', async () => {
      expect((await h.runtime.fence(target())).outcome).toBe('fenced')
      await expect(h.runtime.dispatch(input())).rejects.toMatchObject({ status: 409 })
    })
    it('fence returns already accepted execution', async () => {
      const fact = await h.runtime.dispatch(input())
      expect(await h.runtime.fence(target())).toEqual({ outcome: 'accepted', execution: fact })
    })
    it('wrong execution cannot interrupt accepted work', async () => {
      const fact = await h.runtime.dispatch(input())
      expect(
        await h.runtime.interrupt({
          dispatch_key: fact.dispatch_key,
          expected_runtime_instance_id: h.instanceId,
          execution_id: 'other',
          request_id: 'stop',
        }),
      ).toEqual({ outcome: 'execution_mismatch' })
      expect(await h.runtime.lookup(target())).toEqual({ outcome: 'found', execution: fact })
    })
  })
}
