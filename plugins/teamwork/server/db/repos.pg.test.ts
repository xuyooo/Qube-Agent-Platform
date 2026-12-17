import type { PoolClient } from 'pg'
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { getTestDatabase } from '../../../../control-plane/test/teamwork/setup.js'
import type { ReconcileJob, Tx } from '../../contracts/index.js'
import { reposContract } from '../../test/contracts/repos.contract.js'
import {
  epoch,
  resourceFixture,
  runFixture,
  taskFixture,
  workItemFixture,
} from '../../test/mocks/fixtures.js'
import { RECONCILE_QUEUE, createQueue, createRepos } from './index.js'

// F0 setup creates/drops only its random disposable database and applies the
// actual migration chain. It fails explicitly when TEST_DATABASE_URL is absent.
beforeAll(async () => {
  await getTestDatabase().boss.createQueue(RECONCILE_QUEUE)
})
async function reset() {
  const db = getTestDatabase()
  await db.boss.deleteAllJobs(RECONCILE_QUEUE)
  await db.pool.query(`TRUNCATE teamwork_v3_queue_receipts, teamwork_v3_events,
    teamwork_v3_inputs, teamwork_v3_artifacts, teamwork_v3_sessions,
    teamwork_v3_resources, teamwork_v3_work_items, teamwork_v3_runs,
    teamwork_v3_commands, teamwork_v3_settings, teamwork_v3_tasks RESTART IDENTITY`)
}
reposContract('PostgreSQL + pg-boss', async () => {
  await reset()
  const db = getTestDatabase()
  return {
    repos: createRepos(db.pool),
    queue: createQueue(db.boss),
    async jobs() {
      return (
        await db.pool.query<{ data: ReconcileJob }>(
          'SELECT data FROM teamwork_test_queue.job WHERE name=$1 ORDER BY created_on,id',
          [RECONCILE_QUEUE],
        )
      ).rows.map((r) => r.data)
    },
    async close() {}, // F0 owns database lifecycle, reset isolates each example.
  }
})

function txFor(client: PoolClient): Tx {
  return {
    query: client.query.bind(client),
    db: { executeSql: (sql, values) => client.query(sql, values) },
  }
}
describe('real database race and isolation evidence', () => {
  beforeEach(reset)
  async function seed() {
    const repos = createRepos(getTestDatabase().pool)
    await repos.withTx((tx) => repos.insertTask(tx, taskFixture()))
    return repos
  }
  async function race(winner: (tx: Tx) => Promise<boolean>, loser: (tx: Tx) => Promise<boolean>) {
    const db = getTestDatabase()
    const a = await db.pool.connect()
    const b = await db.pool.connect().catch((e) => {
      a.release()
      throw e
    })
    let pending: Promise<boolean> | undefined
    try {
      await a.query('BEGIN')
      await b.query('BEGIN')
      await b.query("SET LOCAL statement_timeout='15s'")
      const aPid = (await a.query('SELECT pg_backend_pid() AS pid')).rows[0].pid
      const bPid = (await b.query('SELECT pg_backend_pid() AS pid')).rows[0].pid
      expect(aPid).not.toBe(bPid)
      expect(await winner(txFor(a))).toBe(true)
      pending = loser(txFor(b))
      void pending.catch(() => {})
      let blocked = false
      const deadline = Date.now() + 10_000
      while (Date.now() < deadline) {
        const observed = await db.pool.query(
          'SELECT $1::int=ANY(pg_blocking_pids($2::int)) AS blocked',
          [aPid, bPid],
        )
        if (observed.rows[0].blocked) {
          blocked = true
          break
        }
      }
      expect(blocked, 'must observe two distinct backends contending').toBe(true)
      await a.query('COMMIT')
      expect(await pending).toBe(false)
      await b.query('COMMIT')
    } finally {
      try {
        await a.query('ROLLBACK')
      } finally {
        a.release()
        await pending?.catch(() => {})
        try {
          await b.query('ROLLBACK')
        } finally {
          b.release()
        }
      }
    }
  }
  it('serializes competing coordinator claims including unknown occupancy', async () => {
    const repos = await seed()
    await race(
      (tx) => repos.insertRun(tx, runFixture({ status: 'unknown' })),
      (tx) => repos.insertRun(tx, runFixture({ id: 'second', dispatch_key: 'second' })),
    )
  })
  it('CAS makes exactly one version update win across connections', async () => {
    const repos = await seed()
    await race(
      (tx) => repos.saveTask(tx, taskFixture({ version: 1, title: 'winner' }), 0),
      (tx) => repos.saveTask(tx, taskFixture({ version: 1, title: 'loser' }), 0),
    )
  })
  it('hides task, event and actual pg-boss message until commit; rollback removes all', async () => {
    const db = getTestDatabase()
    const repos = createRepos(db.pool)
    const queue = createQueue(db.boss)
    const job: ReconcileJob = {
      task_id: 'task-1',
      owner_id: 'owner-1',
      reason: 'command',
      dedupe_key: 'job',
      not_before: null,
    }
    for (const rollback of [true, false]) {
      const work = repos.withTx(async (tx) => {
        await repos.insertTask(tx, taskFixture())
        await repos.appendEvent(tx, {
          task_id: 'task-1',
          kind: 'task_created',
          actor: { id: 'owner-1', kind: 'owner' },
          payload: {},
          dedupe_key: 'event',
          created_at: epoch,
        })
        const id = await queue.enqueue(tx, job)
        expect(id).not.toBeNull()
        expect((await db.pool.query('SELECT id FROM teamwork_v3_tasks')).rowCount).toBe(0)
        expect((await db.pool.query('SELECT id FROM teamwork_v3_events')).rowCount).toBe(0)
        expect(
          (await db.pool.query('SELECT id FROM teamwork_test_queue.job WHERE id=$1', [id]))
            .rowCount,
        ).toBe(0)
        if (rollback) throw new Error('abort')
      })
      if (rollback) await expect(work).rejects.toThrow('abort')
      else await work
      expect((await db.pool.query('SELECT id FROM teamwork_v3_tasks')).rowCount).toBe(
        rollback ? 0 : 1,
      )
      expect((await db.pool.query('SELECT id FROM teamwork_v3_events')).rowCount).toBe(
        rollback ? 0 : 1,
      )
      expect(
        (
          await db.pool.query('SELECT id FROM teamwork_test_queue.job WHERE name=$1', [
            RECONCILE_QUEUE,
          ])
        ).rowCount,
      ).toBe(rollback ? 0 : 1)
    }
    await repos.withTx(async (tx) => {
      expect(await queue.enqueue(tx, job)).toBeNull()
    })
    expect(await db.boss.fetch(RECONCILE_QUEUE)).toHaveLength(1)
  })
  it('enforces workspace resource slots and permits replacement without losing history', async () => {
    const repos = await seed()
    const first = resourceFixture({ type: 'mount', workspace_id: 'workspace-1', state: 'released' })
    await repos.withTx((tx) => repos.insertResource(tx, first))
    await expect(
      repos.withTx((tx) => repos.insertResource(tx, { ...first, id: 'duplicate' })),
    ).rejects.toMatchObject({ code: '23505' })
    await repos.withTx(async (tx) => {
      expect(
        await repos.saveResource(
          tx,
          { ...first, state: 'orphan', replaced_by: 'new', version: 1 },
          null,
          0,
        ),
      ).toBe(true)
      await repos.insertResource(tx, { ...first, id: 'new' })
      expect(await repos.resources(tx, 'task-1')).toHaveLength(2)
    })
  })
  it('rejects cross-task WorkItem runs and preserves command payload identity', async () => {
    const repos = await seed()
    await repos.withTx(async (tx) => {
      await repos.insertTask(tx, taskFixture({ id: 'task-2' }))
      await repos.insertWorkItem(tx, workItemFixture({ task_id: 'task-2' }))
    })
    await expect(
      repos.withTx((tx) =>
        repos.insertRun(tx, runFixture({ kind: 'member', work_item_id: 'item-1' })),
      ),
    ).rejects.toMatchObject({ code: '23503' })
    const command = {
      scope_key: 'task-1',
      request_id: 'request',
      payload_hash: 'hash',
      actor: { id: 'owner-1', kind: 'owner' as const },
      status: 'pending' as const,
      response: null,
      created_at: epoch,
      completed_at: null,
    }
    await repos.withTx((tx) => repos.claimCommand(tx, command))
    await expect(
      repos.withTx((tx) => repos.saveCommand(tx, { ...command, payload_hash: 'different' })),
    ).rejects.toThrow('conflict')
  })
})
