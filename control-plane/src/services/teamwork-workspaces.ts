import type { PoolClient } from 'pg'
import { pool } from './db/pool'

export class TeamworkWorkspaceBusy extends Error {
  constructor() {
    super('Workspace is in use by Teamwork. Finish or cancel its active tasks before deletion.')
  }
}

// Shared transaction locks cover admission through commit. Teardown takes the
// exclusive session lock before interrupting sessions or removing workloads.
const lockKey = "hashtextextended('teamwork:workspace:' || $1::text, 0)"
export async function admitWorkspace(tx: Pick<PoolClient, 'query'>, id: string) {
  const { rows } = await tx.query('SELECT pg_try_advisory_xact_lock_shared(' + lockKey + ') AS ok', [id])
  return rows[0].ok === true
}

export async function assertWorkspaceIdle(tx: Pick<PoolClient, 'query'>, id: string) {
  const { rowCount } = await tx.query(`
    SELECT 1 FROM managed_executions
      WHERE workspace_id=$1 AND fact->>'status' IN ('queued','starting','running','waiting_input','unknown')
    UNION ALL
    SELECT 1 FROM teamwork_v3_tasks t
      WHERE status IN ('ready','in_progress','blocked','in_review')
        AND (coordinator_id=$1 OR EXISTS (
          SELECT FROM teamwork_v3_work_items WHERE task_id=t.id AND assignee_id=$1))
    LIMIT 1`, [id])
  if (rowCount) throw new TeamworkWorkspaceBusy()
}

export async function withWorkspaceDeletion(id: string, destroy: () => Promise<void>) {
  if (!process.env.TEAMWORK_RUNTIME_KEYS_FILE) {
    await assertWorkspaceIdle(pool, id)
    return destroy()
  }
  const client = await pool.connect()
  let locked = false
  try {
    const { rows } = await client.query('SELECT pg_try_advisory_lock(' + lockKey + ') AS ok', [id])
    if (!rows[0].ok) throw new TeamworkWorkspaceBusy()
    locked = true
    await assertWorkspaceIdle(client, id)
    await destroy()
  } finally {
    try {
      if (locked) await client.query('SELECT pg_advisory_unlock(' + lockKey + ')', [id])
      locked = false
    } finally {
      client.release(locked)
    }
  }
}
