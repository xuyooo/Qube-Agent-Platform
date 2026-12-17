import type { PgBoss } from 'pg-boss'
import { ReconcileJobSchema } from '../../contracts/index.js'
import type { QueuePort } from '../ports.js'

export const RECONCILE_QUEUE = 'teamwork-reconcile'

/** The host starts pg-boss and creates this queue before serving commands. */
export function createQueue(boss: Pick<PgBoss, 'send'>): QueuePort {
  return {
    async enqueue(tx, input) {
      const job = ReconcileJobSchema.parse(input)
      const claim = await tx.query(
        'INSERT INTO teamwork_v3_queue_receipts(dedupe_key,job) VALUES($1,$2) ON CONFLICT DO NOTHING RETURNING dedupe_key',
        [job.dedupe_key, JSON.stringify(job)],
      )
      if (!claim.rowCount) {
        const old = await tx.query<{ same: boolean }>(
          'SELECT job=$2::jsonb AS same FROM teamwork_v3_queue_receipts WHERE dedupe_key=$1',
          [job.dedupe_key, JSON.stringify(job)],
        )
        if (!old.rows[0]?.same) throw new Error('Queue idempotency conflict')
        return null
      }
      const id = await boss.send(RECONCILE_QUEUE, job, {
        db: tx.db,
        ...(job.not_before ? { startAfter: new Date(job.not_before) } : {}),
      })
      if (!id) throw new Error('Queue did not persist claimed job')
      await tx.query('UPDATE teamwork_v3_queue_receipts SET job_id=$2 WHERE dedupe_key=$1', [
        job.dedupe_key,
        id,
      ])
      return id
    },
  }
}
