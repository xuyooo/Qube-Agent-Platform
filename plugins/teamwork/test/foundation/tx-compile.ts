import type { PoolClient } from 'pg'
import type { PgBoss } from 'pg-boss'
import type { Tx } from '../../contracts/tx.js'

/** Compile-only recipe for D1. Lifecycle/rollback belongs to WithTx's implementation. */
export async function queueInsideTransaction(client: PoolClient, boss: PgBoss) {
  const tx: Tx = {
    query: client.query.bind(client),
    db: { executeSql: (text, values) => client.query(text, values) },
  }
  await tx.query<{ id: string }>('SELECT id FROM teamwork_v3_tasks WHERE id = $1', ['task'])
  return boss.send('teamwork-reconcile', { task_id: 'task' }, { db: tx.db })
}
