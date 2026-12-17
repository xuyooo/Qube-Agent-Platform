import type { PoolClient } from 'pg'
import { afterEach, describe, expect, it } from 'vitest'
import type { TestDatabase } from '../../../../control-plane/test/teamwork/db-harness.js'
import type { Tx } from '../../contracts/index.js'
import { FakeClock } from '../../test/fakes/clock.js'
import { FakeLifecycleGuard } from '../../test/fakes/collaborators.js'
import { FakeExecution } from '../../test/fakes/execution.js'
import { runFixture, taskFixture } from '../../test/mocks/fixtures.js'
import { prepareTeamworkQueues } from '../../worker/register.js'
import { RECONCILE_QUEUE, createQueue, createRepos } from '../db/index.js'
import { createRunLifecycle } from './index.js'
import { lifecycleContract, workflow } from './lifecycle.contract.js'

describe.skipIf(!process.env.TEST_DATABASE_URL)('T2 real PostgreSQL + pg-boss', () => {
  let db: TestDatabase | undefined
  afterEach(async () => {
    const current = db
    db = undefined
    if (current) await current.close()
  })
  async function ports() {
    // F0 creates a NEW random database for this example, verifies its name/OID,
    // and close only drops that database. No tables or queues are cleared.
    const { createTestDatabase } = await import(
      '../../../../control-plane/test/teamwork/db-harness.js'
    )
    db = await createTestDatabase(process.env.TEST_DATABASE_URL!)
    await prepareTeamworkQueues(db.boss)
    return { repos: createRepos(db.pool), queue: createQueue(db.boss) }
  }
  lifecycleContract('same lifecycle contract on D1', ports)
  it('two PG backends visibly contend on Task and only one claim commits', async () => {
    const { repos, queue } = await ports()
    const database = db!
    const lifecycle = createRunLifecycle({
      repos,
      queue,
      clock: new FakeClock(),
      execution: new FakeExecution(),
      lifecycle: new FakeLifecycleGuard(),
      ownerId: 'owner-1',
      buildInput: async () => ({ expected_runtime_instance_id: 'runtime-1', prompt: 'Test' }),
    })
    await repos.withTx((tx) =>
      repos.insertTask(tx, taskFixture({ status: 'ready', workflow_snapshot: workflow })),
    )
    const a = await database.pool.connect()
    const b = await database.pool.connect().catch((error) => {
      a.release()
      throw error
    })
    const wrap = (client: PoolClient): Tx => ({
      query: client.query.bind(client),
      db: { executeSql: (sql, values) => client.query(sql, values) },
    })
    let pending: Promise<boolean> | undefined
    try {
      await a.query('BEGIN')
      await b.query('BEGIN')
      await b.query("SET LOCAL statement_timeout='15s'")
      const aPid = (await a.query('SELECT pg_backend_pid() AS pid')).rows[0].pid
      const bPid = (await b.query('SELECT pg_backend_pid() AS pid')).rows[0].pid
      expect(aPid).not.toBe(bPid)
      expect(await lifecycle.claim(wrap(a), runFixture())).toBe(true)
      pending = lifecycle.claim(wrap(b), runFixture({ id: 'second', dispatch_key: 'second' }))
      void pending.catch(() => {})
      let blocked = false
      const deadline = Date.now() + 10_000
      while (Date.now() < deadline) {
        const observation = await database.pool.query(
          'SELECT $1::int=ANY(pg_blocking_pids($2::int)) AS blocked',
          [aPid, bPid],
        )
        if (observation.rows[0].blocked) {
          blocked = true
          break
        }
      }
      expect(blocked, 'must observe separate backend lock contention').toBe(true)
      // Neither the Run nor its actual pg-boss job is visible before commit.
      expect((await database.pool.query('SELECT id FROM teamwork_v3_runs')).rows).toHaveLength(0)
      expect(
        (
          await database.pool.query('SELECT id FROM teamwork_test_queue.job WHERE name=$1', [
            RECONCILE_QUEUE,
          ])
        ).rows,
      ).toHaveLength(0)
      await a.query('COMMIT')
      expect(await pending).toBe(false)
      await b.query('COMMIT')
      expect((await database.pool.query('SELECT id FROM teamwork_v3_runs')).rows).toHaveLength(1)
      expect(
        (
          await database.pool.query('SELECT id FROM teamwork_test_queue.job WHERE name=$1', [
            RECONCILE_QUEUE,
          ])
        ).rows,
      ).toHaveLength(1)
    } finally {
      try {
        await a.query('ROLLBACK')
        if (pending) await pending.catch(() => {})
        await b.query('ROLLBACK')
      } finally {
        a.release()
        b.release()
      }
    }
  })
})
