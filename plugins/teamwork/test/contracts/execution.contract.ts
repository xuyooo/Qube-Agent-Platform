import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type {
  ExecutionPort,
  PrepareExecutionInput,
} from '../../../../internal/types/managed-execution.js'

/** P1 must run this suite against its durable Core adapter, not only the fake. */
export function executionContract(
  name: string,
  setup: () => Promise<{
    execution: ExecutionPort
    input: PrepareExecutionInput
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
    it('concurrent prepare returns one complete queued identity; dispatch consumes it once', async () => {
      const facts = await Promise.all(
        Array.from({ length: 10 }, () => h.execution.prepare(h.input)),
      )
      expect(new Set(facts.map((f) => f.id)).size).toBe(1)
      expect(new Set(facts.map((f) => f.session_id)).size).toBe(1)
      expect(facts[0]).toMatchObject({
        status: 'queued',
        send_state: 'not_sent',
        last_seq: 0,
        started_at: null,
      })
      expect(facts[0].session_id).toBeTruthy()
      const request = { ...h.input, execution_id: facts[0].id }
      const dispatched = await Promise.all(
        Array.from({ length: 10 }, () => h.execution.dispatch(request)),
      )
      expect(new Set(dispatched.map((f) => f.id))).toEqual(new Set([facts[0].id]))
      expect(await h.execution.prepare(h.input)).toEqual(dispatched[0])
    })
    it('dispatch without a registered identity is rejected', async () => {
      await expect(
        h.execution.dispatch({ ...h.input, execution_id: 'unprepared' }),
      ).rejects.toMatchObject({ status: 404 })
      const prepared = await h.execution.prepare(h.input)
      expect(prepared).toMatchObject({
        status: 'queued',
        send_state: 'not_sent',
      })
    })
    it.each([
      { prompt: 'Different prompt' },
      { workspace_id: 'other-workspace' },
      { session_id: 'other-session' },
      { expected_runtime_instance_id: 'other-instance' },
      { caller: { actor_id: 'different-actor', service_id: 'teamwork' } },
      { caller: { actor_id: 'owner-1', service_id: 'different-service' } },
    ])('freezes the complete input: %j', async (change) => {
      const fact = await h.execution.prepare(h.input)
      await expect(h.execution.prepare({ ...h.input, ...change })).rejects.toMatchObject({
        status: 409,
      })
      await expect(
        h.execution.dispatch({ ...h.input, ...change, execution_id: fact.id }),
      ).rejects.toMatchObject({ status: 409 })
      expect(await h.execution.prepare(h.input)).toEqual(fact)
    })
    it('equivalent input property order replays the same registration', async () => {
      const fact = await h.execution.prepare(h.input)
      const reordered = {
        ...h.input,
        owner: {
          owner_ref: h.input.owner.owner_ref,
          owner_id: h.input.owner.owner_id,
        },
        caller: {
          service_id: h.input.caller.service_id,
          actor_id: h.input.caller.actor_id,
        },
      }
      expect(await h.execution.prepare(reordered)).toEqual(fact)
      expect((await h.execution.dispatch({ ...reordered, execution_id: fact.id })).id).toBe(fact.id)
    })
    it('foreign owner cannot read, interrupt, subscribe or replay either phase', async () => {
      const fact = await h.execution.prepare(h.input)
      for (const owner of [
        { ...h.input.owner, owner_id: 'other' },
        { ...h.input.owner, owner_ref: 'other-task' },
      ]) {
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
        await expect(h.execution.prepare({ ...h.input, owner })).rejects.toMatchObject({
          status: 404,
        })
        await expect(
          h.execution.dispatch({ ...h.input, execution_id: fact.id, owner }),
        ).rejects.toMatchObject({ status: 404 })
      }
    })
    it('pre-dispatch interrupt permanently fences the identity, including prepare replay', async () => {
      const fact = await h.execution.prepare(h.input)
      const stopped = await h.execution.interrupt({
        execution_id: fact.id,
        owner: fact.owner,
        expected_runtime_instance_id: h.input.expected_runtime_instance_id,
        dispatch_key: fact.dispatch_key,
        request_id: 'stop',
        reason: 'cancel',
      })
      expect(stopped).toMatchObject({
        outcome: 'fenced',
        execution: { status: 'interrupted', send_state: 'fenced' },
      })
      expect(await h.execution.prepare(h.input)).toEqual(stopped.execution)
      await expect(
        h.execution.dispatch({ ...h.input, execution_id: fact.id }),
      ).rejects.toMatchObject({ status: 409 })
    })
    it('unknown execution ID returns null only to the authorized lookup scope', async () => {
      expect(
        await h.execution.get({
          execution_id: 'missing',
          owner: h.input.owner,
        }),
      ).toBeNull()
    })
  })
}
