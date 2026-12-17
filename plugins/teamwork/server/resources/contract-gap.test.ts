import { describe, expect, it } from 'vitest'
import { AfsObservationSchema, type AfsOperation } from '../../contracts/index.js'
import { FakeAfs } from '../../test/fakes/afs.js'
import { FakeClock } from '../../test/fakes/clock.js'
import type { AfsPort } from '../ports.js'

const operation: AfsOperation = {
  owner_id: 'owner-1',
  op_attempt: 1,
  task_id: 'task-1',
  workspace_id: 'workspace-1',
  resource_id: 'resource-1',
  external_id: 'share-1',
  op_id: 'old-mount',
  operation: 'mount',
  path: '/mnt/afs/task-1',
}

describe('T3 AFS evidence repair regression (not ResourceManager acceptance)', () => {
  for (const mode of ['read_only', 'absent'] as const) {
    it(`${mode} still cannot distinguish history, but the read-only evidence port can`, async () => {
      const clock = new FakeClock()
      const live = new FakeAfs(clock)
      const fenced = new FakeAfs(clock)
      const liveGate = live.hold(operation.op_id)
      const fencedGate = fenced.hold(operation.op_id)
      const livePending = live.execute(operation)
      const fencedPending = fenced.execute(operation)
      // This control is deliberately outside AfsPort. A restarted manager cannot call it.
      fenced.invalidateOperation(operation)
      const observation = {
        external_id: operation.external_id,
        mode,
        observed_at: clock.now().toISOString(),
        digest: 'same-digest',
      }
      live.setObservation(operation, observation)
      fenced.setObservation(operation, observation)
      clock.advance(3_600_000)
      const livePort: AfsPort = live
      const fencedPort: AfsPort = fenced
      expect(await livePort.probe(operation)).toEqual(await fencedPort.probe(operation))
      expect(await live.restart().verifyOperation(operation)).toMatchObject({ outcome: 'unknown' })
      expect(await fenced.restart().verifyOperation(operation)).toMatchObject({
        outcome: 'invalidated',
        operation,
      })
      // Release both old invocations to demonstrate the difference hidden by probe.
      liveGate.resolve()
      fencedGate.resolve()
      expect(await livePending).toMatchObject({ outcome: 'confirmed' })
      expect(await fencedPending).toMatchObject({
        outcome: 'rejected',
        definitely_not_applied: true,
      })
      expect((await livePort.probe(operation)).mode).toBe('read_write')
      expect((await fencedPort.probe(operation)).mode).toBe(mode)
    })
  }

  it('a newer confirmed seal is not an invalidation receipt for the older mount', async () => {
    const afs = new FakeAfs()
    const gate = afs.hold(operation.op_id)
    const pending = afs.execute(operation)
    expect(await afs.execute({ ...operation, op_id: 'new-seal', operation: 'seal' })).toMatchObject(
      { outcome: 'confirmed', observation: { mode: 'read_only' } },
    )
    expect(await afs.verifyOperation(operation)).toMatchObject({ outcome: 'unknown' })
    gate.resolve()
    await pending
    expect((await afs.probe(operation)).mode).toBe('read_write')
  })

  it('the strict observation schema cannot transport operation invalidation proof', () => {
    const observation = {
      external_id: 'share-1',
      mode: 'read_only',
      observed_at: '2026-01-01T00:00:00.000Z',
      digest: null,
    }
    expect(AfsObservationSchema.safeParse(observation).success).toBe(true)
    expect(
      AfsObservationSchema.safeParse({
        ...observation,
        invalidated_op_id: operation.op_id,
        authoritative: true,
      }).success,
    ).toBe(false)
  })
})
