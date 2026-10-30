import { afterEach, describe, expect, it } from 'vitest'
import type { TestDatabase } from '../../../../control-plane/test/teamwork/db-harness.js'
import { FakeAfs } from '../../test/fakes/afs.js'
import { FakeClock } from '../../test/fakes/clock.js'
import { deferred } from '../../test/fakes/control.js'
import { taskFixture } from '../../test/mocks/fixtures.js'
import { RECONCILE_QUEUE, createQueue, createRepos } from '../db/index.js'
import { createResourceManager } from './index.js'
import { resourceContract } from './resources.contract.js'

describe.skipIf(!process.env.TEST_DATABASE_URL)('T3 real PostgreSQL and pg-boss', () => {
  let db: TestDatabase | undefined
  afterEach(async () => {
    const old = db
    db = undefined
    if (old) await old.close()
  })
  async function ports() {
    const { createTestDatabase } = await import(
      '../../../../control-plane/test/teamwork/db-harness.js'
    )
    db = await createTestDatabase(process.env.TEST_DATABASE_URL!)
    await db.boss.createQueue(RECONCILE_QUEUE)
    return { repos: createRepos(db.pool), queue: createQueue(db.boss) }
  }
  resourceContract('same lifecycle contract on D1', ports, 1000)
  it('uncommitted intent/event/job are invisible; another connection waits on Task', async () => {
    const { repos, queue } = await ports()
    const database = db!
    const clock = new FakeClock()
    const afs = new FakeAfs(clock)
    await repos.withTx((tx) => repos.insertTask(tx, taskFixture({ status: 'ready' })))
    const entered = deferred<number>()
    const release = deferred<void>()
    let held = false
    const manager = createResourceManager({
      repos,
      clock,
      afs,
      ownerId: 'owner-1',
      queue: {
        async enqueue(tx, job) {
          const result = await queue.enqueue(tx, job)
          if (!held) {
            held = true
            const pid = (await tx.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]
              .pid
            entered.resolve(pid)
            await release.promise
          }
          return result
        },
      },
    })
    const first = manager.prepare('task-1')
    void first.catch(() => {})
    let second: ReturnType<typeof manager.prepare> | undefined
    try {
      const blocker = await entered.promise
      second = manager.prepare('task-1')
      void second.catch(() => {})
      let observed = false
      const deadline = Date.now() + 10000
      while (Date.now() < deadline) {
        const result = await database.pool.query<{ blocked: boolean }>(
          'SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE $1::int=ANY(pg_blocking_pids(pid))) AS blocked',
          [blocker],
        )
        if (result.rows[0].blocked) {
          observed = true
          break
        }
      }
      expect(observed).toBe(true)
      for (const table of ['teamwork_v3_resources', 'teamwork_v3_commands', 'teamwork_v3_events']) {
        expect(
          (await database.pool.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n,
        ).toBe(0)
      }
      expect(
        (await database.pool.query('SELECT count(*)::int AS n FROM teamwork_test_queue.job'))
          .rows[0].n,
      ).toBe(0)
      expect(afs.executeScript.calls).toHaveLength(0)
    } finally {
      release.resolve()
      await first
      if (second) await second
    }
    await manager.prepare('task-1')
    expect(afs.executeScript.calls.map(([op]) => op.operation)).toEqual(['create', 'mount'])
    expect(
      (await database.pool.query('SELECT op_attempt FROM teamwork_v3_resources')).rows,
    ).toEqual([{ op_attempt: 2 }])
  })
  it('queue failure rolls back physical intent, internal command, event and actual pg-boss job', async () => {
    const { repos, queue } = await ports()
    await repos.withTx((tx) => repos.insertTask(tx, taskFixture({ status: 'ready' })))
    const manager = createResourceManager({
      repos,
      queue: {
        async enqueue(tx, job) {
          await queue.enqueue(tx, job)
          throw new Error('rollback after actual pg-boss send')
        },
      },
      afs: new FakeAfs(),
      clock: new FakeClock(),
      ownerId: 'owner-1',
    })
    await expect(manager.prepare('task-1')).rejects.toThrow('rollback after actual pg-boss send')
    for (const table of [
      'teamwork_v3_resources',
      'teamwork_v3_commands',
      'teamwork_v3_events',
      'teamwork_test_queue.job',
    ]) {
      expect((await db!.pool.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n).toBe(0)
    }
  })
})
