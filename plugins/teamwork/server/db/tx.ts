import type { Pool, PoolClient } from 'pg'
import type { Tx, WithTx } from '../../contracts/index.js'

/** The host owns pool lifecycle; both adapters below use one checked-out client. */
export function createWithTx(pool: Pick<Pool, 'connect'>): WithTx {
  return async (work) => {
    const client = await pool.connect()
    let active = true
    let broken = false
    const query = ((...args: Parameters<PoolClient['query']>) => {
      if (!active) throw new Error('Transaction has completed')
      return client.query(...args)
    }) as PoolClient['query']
    const tx: Tx = { query, db: { executeSql: (sql, values) => query(sql, values) } }
    try {
      await client.query('BEGIN')
      const result = await work(tx)
      active = false
      await client.query('COMMIT')
      return result
    } catch (error) {
      active = false
      try {
        await client.query('ROLLBACK')
      } catch (rollbackError) {
        broken = true
        throw new AggregateError([error, rollbackError], 'Transaction and rollback failed')
      }
      throw error
    } finally {
      active = false
      client.release(broken)
    }
  }
}
