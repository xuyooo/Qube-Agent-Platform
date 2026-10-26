import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type {
  DispatchExecutionInput,
  ExecutionPort,
} from '../../../../internal/types/managed-execution.js'

/** P1 can consume this subset with its fake-runtime-backed Core adapter. */
export function executionContract(
  name: string,
  setup: () => Promise<{
    execution: ExecutionPort
    input: DispatchExecutionInput
    close(): Promise<void>
  }>,
) {
  describe(`${name}: shared execution contract`, () => {
    let h: Awaited<ReturnType<typeof setup>>
    beforeEach(async () => {
      h = await setup()
    })
    afterEach(async () => {
      await h?.close()
    })
    it('concurrent same key calls share a stable identity', async () => {
      const facts = await Promise.all(
        Array.from({ length: 10 }, () => h.execution.dispatch(h.input)),
      )
      expect(new Set(facts.map((f) => f.id)).size).toBe(1)
    })
    it('changed payload cannot replay a dispatch key', async () => {
      await h.execution.dispatch(h.input)
      await expect(
        h.execution.dispatch({ ...h.input, prompt: 'Different prompt' }),
      ).rejects.toMatchObject({ status: 409 })
    })
    it('foreign owner cannot read, interrupt, subscribe or replay', async () => {
      const fact = await h.execution.dispatch(h.input)
      const owner = { owner_id: 'other', owner_ref: 'other-task' }
      await expect(h.execution.get({ execution_id: fact.id, owner })).rejects.toMatchObject({
        status: 404,
      })
      await expect(
        h.execution.interrupt({
          execution_id: fact.id,
          owner,
          expected_runtime_instance_id: h.input.expected_runtime_instance_id,
          dispatch_key: fact.dispatch_key,
          request_id: 'stop',
          reason: 'cancel',
        }),
      ).rejects.toMatchObject({ status: 404 })
      await expect(
        h.execution.subscribe({ execution_id: fact.id, owner, after_seq: 0 }, () => {}),
      ).rejects.toMatchObject({ status: 404 })
      await expect(h.execution.dispatch({ ...h.input, owner })).rejects.toMatchObject({
        status: 404,
      })
    })
    it('unknown execution ID returns null only to the authorized lookup scope', async () => {
      expect(await h.execution.get({ execution_id: 'missing', owner: h.input.owner })).toBeNull()
    })
  })
}
