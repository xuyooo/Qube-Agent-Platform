import type { PgBoss } from 'pg-boss'
import { describe, expect, it, vi } from 'vitest'
import type { ReconcileJob, Tx } from '../../contracts/index.js'
import { RECONCILE_QUEUE, createQueue } from './queue.js'

const job: ReconcileJob = {
  task_id: 'task',
  owner_id: 'owner',
  reason: 'command',
  dedupe_key: 'request',
  not_before: '2026-10-27T00:00:00.000Z',
}
describe('queue adapter boundary', () => {
  it('passes the exact transaction adapter and durable schedule to pg-boss', async () => {
    const query = vi.fn().mockResolvedValue({ rowCount: 1, rows: [] })
    const db = { executeSql: vi.fn() }
    const tx = { query, db } as unknown as Tx
    const send = vi.fn().mockResolvedValue('00000000-0000-4000-8000-000000000001')
    const queue = createQueue({ send } as unknown as Pick<PgBoss, 'send'>)
    await expect(queue.enqueue(tx, job)).resolves.toBe('00000000-0000-4000-8000-000000000001')
    expect(send).toHaveBeenCalledExactlyOnceWith(RECONCILE_QUEUE, job, {
      db,
      startAfter: new Date(job.not_before as string),
    })
  })
  it('does not send a duplicate receipt and rejects a changed payload', async () => {
    const query = vi
      .fn()
      .mockResolvedValueOnce({ rowCount: 0 })
      .mockResolvedValueOnce({ rows: [{ same: true }] })
    const tx = { query, db: { executeSql: vi.fn() } } as unknown as Tx
    const send = vi.fn()
    const queue = createQueue({ send } as unknown as Pick<PgBoss, 'send'>)
    expect(await queue.enqueue(tx, job)).toBeNull()
    expect(send).not.toHaveBeenCalled()
    query.mockResolvedValueOnce({ rowCount: 0 }).mockResolvedValueOnce({ rows: [{ same: false }] })
    await expect(queue.enqueue(tx, { ...job, owner_id: 'different' })).rejects.toThrow(
      'idempotency conflict',
    )
    expect(send).not.toHaveBeenCalled()
  })
  it('propagates enqueue failure so the enclosing transaction rolls back', async () => {
    const query = vi.fn().mockResolvedValue({ rowCount: 1 })
    const tx = { query, db: { executeSql: vi.fn() } } as unknown as Tx
    const send = vi.fn().mockRejectedValue(new Error('queue unavailable'))
    const queue = createQueue({ send } as unknown as Pick<PgBoss, 'send'>)
    await expect(queue.enqueue(tx, job)).rejects.toThrow('queue unavailable')
    expect(query).toHaveBeenCalledTimes(1)
  })
})
