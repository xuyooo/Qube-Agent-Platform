import type { PoolClient } from 'pg'
import type { SendOptions } from 'pg-boss'

/** D1 binds both functions to ONE checked-out pg client inside BEGIN/COMMIT.
 * No pool, external I/O, or transaction escape is permitted in the callback.
 * Library parameter/row types are preserved, not replaced with opaque connections.
 */
export interface Tx {
  readonly query: PoolClient['query']
  readonly db: NonNullable<SendOptions['db']>
}
export type WithTx = <T>(work: (tx: Tx) => Promise<T>) => Promise<T>
