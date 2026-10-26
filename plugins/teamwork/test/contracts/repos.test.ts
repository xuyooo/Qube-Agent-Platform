import { describe, expect, it } from 'vitest'
import { deferred } from '../fakes/control.js'
import { FakeQueue, InMemoryRepos } from '../fakes/repos.js'
import { runFixture, taskFixture } from '../mocks/fixtures.js'
import { reposContract } from './repos.contract.js'

reposContract('InMemoryRepos', async () => {
  const repos = new InMemoryRepos()
  const queue = new FakeQueue(repos)
  return { repos, queue, jobs: async () => queue.messages.map((m) => m.job), close: async () => {} }
})

describe('memory-only fault controls', () => {
  it('rejects foreign transaction adapters and unsupported SQL', async () => {
    const repos = new InMemoryRepos()
    const other = new InMemoryRepos()
    const queue = new FakeQueue(repos)
    await other.withTx(async (tx) => {
      await expect(
        queue.enqueue(tx, {
          task_id: 'task-1',
          owner_id: 'owner-1',
          reason: 'sweep',
          dedupe_key: 'job',
          not_before: null,
        }),
      ).rejects.toThrow('Foreign')
      await expect(tx.db.executeSql('SELECT 1')).rejects.toThrow('Unsupported')
      expect(() => tx.query('SELECT 1')).toThrow('does not execute SQL')
    })
  })
  it('serializes transactions without overwriting a concurrent winner', async () => {
    const repos = new InMemoryRepos()
    const gate = deferred<void>()
    const entered = deferred<void>()
    await repos.withTx((tx) => repos.insertTask(tx, taskFixture()))
    const first = repos.withTx(async (tx) => {
      entered.resolve()
      await gate.promise
      return repos.insertRun(tx, runFixture())
    })
    await entered.promise
    const second = repos.withTx((tx) =>
      repos.insertRun(tx, runFixture({ id: 'run-2', dispatch_key: 'key-2' })),
    )
    gate.resolve()
    expect(await Promise.all([first, second])).toEqual([true, false])
  })
  it('commit and queue faults roll back; queue observes tx.db and deduplicates', async () => {
    const repos = new InMemoryRepos()
    const queue = new FakeQueue(repos)
    const job = {
      task_id: 'task-1',
      owner_id: 'owner-1',
      reason: 'command' as const,
      dedupe_key: 'job',
      not_before: null,
    }
    repos.failNextCommit = new Error('commit fault')
    await expect(
      repos.withTx(async (tx) => {
        await repos.insertTask(tx, taskFixture())
        await queue.enqueue(tx, job)
      }),
    ).rejects.toThrow('commit fault')
    expect(queue.messages).toEqual([])
    queue.failNext = new Error('queue fault')
    await expect(
      repos.withTx(async (tx) => {
        await repos.insertTask(tx, taskFixture())
        await queue.enqueue(tx, job)
      }),
    ).rejects.toThrow('queue fault')
    await repos.withTx(async (tx) => {
      expect(await repos.getTask(tx, 'task-1', 'owner-1', false)).toBeNull()
      expect(await queue.enqueue(tx, job)).toBeTypeOf('string')
      expect(await queue.enqueue(tx, job)).toBeNull()
      expect(queue.messages).toEqual([])
    })
    expect(queue.messages).toHaveLength(1)
  })
})
