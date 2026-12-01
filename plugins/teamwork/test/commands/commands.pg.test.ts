import { afterAll, beforeAll, describe } from 'vitest'
import type { ReconcileJob } from '../../contracts/index.js'
import { RECONCILE_QUEUE, createQueue, createRepos } from '../../server/db/index.js'
import { prepareTeamworkQueues } from '../../worker/register.js'
import { commandContract } from './commands.contract.js'
import { reviewContract } from './review.contract.js'

describe.skipIf(!process.env.TEST_DATABASE_URL)(
  'T1 real PostgreSQL + pg-boss (requires TEST_DATABASE_URL)',
  () => {
    let db: Awaited<
      ReturnType<
        typeof import('../../../../control-plane/test/teamwork/db-harness.js')['createTestDatabase']
      >
    >
    beforeAll(async () => {
      const { createTestDatabase } = await import(
        '../../../../control-plane/test/teamwork/db-harness.js'
      )
      db = await createTestDatabase(process.env.TEST_DATABASE_URL!)
      await prepareTeamworkQueues(db.boss)
    }, 120_000)
    afterAll(async () => {
      if (db) await db.close()
    })
    async function ports() {
      await db.boss.deleteAllJobs(RECONCILE_QUEUE)
      await db.pool.query(`TRUNCATE teamwork_v3_queue_receipts, teamwork_v3_events,
      teamwork_v3_inputs, teamwork_v3_artifacts, teamwork_v3_sessions,
      teamwork_v3_resources, teamwork_v3_work_items, teamwork_v3_runs,
      teamwork_v3_commands, teamwork_v3_settings, teamwork_v3_tasks RESTART IDENTITY`)
      return {
        repos: createRepos(db.pool),
        queue: createQueue(db.boss),
        jobs: async () =>
          (
            await db.pool.query<{ data: ReconcileJob }>(
              'SELECT data FROM teamwork_test_queue.job WHERE name=$1',
              [RECONCILE_QUEUE],
            )
          ).rows.map((row) => row.data),
      }
    }
    commandContract('actual command transactions', ports)
    reviewContract('actual review transactions', ports)
  },
)
