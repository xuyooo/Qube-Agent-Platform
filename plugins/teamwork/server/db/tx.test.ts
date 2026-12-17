import type { Pool, PoolClient } from 'pg'
import { describe, expect, it, vi } from 'vitest'
import type { Tx } from '../../contracts/index.js'
import { createWithTx } from './tx.js'

function connection() {
  const query = vi.fn(async (_sql: string) => ({ rows: [], rowCount: 0 }))
  const release = vi.fn()
  const client = { query, release } as unknown as PoolClient
  const pool = { connect: vi.fn(async () => client) } as unknown as Pick<Pool, 'connect'>
  return { query, release, withTx: createWithTx(pool) }
}
describe('transaction ownership and cleanup', () => {
  it('shares one client with the queue adapter and rejects escaped handles', async () => {
    const c = connection()
    let escaped!: Tx
    expect(
      await c.withTx(async (tx) => {
        escaped = tx
        await tx.query('domain')
        await tx.db.executeSql('queue')
        return 7
      }),
    ).toBe(7)
    expect(c.query.mock.calls.map(([sql]) => sql)).toEqual(['BEGIN', 'domain', 'queue', 'COMMIT'])
    expect(c.release).toHaveBeenCalledExactlyOnceWith(false)
    expect(() => escaped.query('late')).toThrow('completed')
    expect(() => escaped.db.executeSql('late')).toThrow('completed')
  })
  it('rolls back callback failure and releases the connection', async () => {
    const c = connection()
    await expect(
      c.withTx(async () => {
        throw new Error('domain failed')
      }),
    ).rejects.toThrow('domain failed')
    expect(c.query.mock.calls.map(([sql]) => sql)).toEqual(['BEGIN', 'ROLLBACK'])
    expect(c.release).toHaveBeenCalledExactlyOnceWith(false)
  })
  it('discards a connection when rollback fails and retains both errors', async () => {
    const c = connection()
    c.query.mockImplementation(async (sql) => {
      if (sql === 'ROLLBACK') throw new Error('connection lost')
      return { rows: [], rowCount: 0 }
    })
    await expect(
      c.withTx(async () => {
        throw new Error('original')
      }),
    ).rejects.toBeInstanceOf(AggregateError)
    expect(c.release).toHaveBeenCalledExactlyOnceWith(true)
  })
  it('does not return success when commit fails', async () => {
    const c = connection()
    c.query.mockImplementation(async (sql) => {
      if (sql === 'COMMIT') throw new Error('commit failed')
      return { rows: [], rowCount: 0 }
    })
    await expect(c.withTx(async () => 'value')).rejects.toThrow('commit failed')
    expect(c.query.mock.calls.map(([sql]) => sql)).toEqual(['BEGIN', 'COMMIT', 'ROLLBACK'])
  })
})
