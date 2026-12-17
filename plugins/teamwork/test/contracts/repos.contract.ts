import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ReconcileJob, Tx } from '../../contracts/index.js'
import type { QueuePort, Repos } from '../../server/ports.js'
import {
  epoch,
  resourceFixture,
  runFixture,
  taskFixture,
  workItemFixture,
} from '../mocks/fixtures.js'

/** D1 supplies a fresh real repo/queue plus committed-message observer for each test. */
export function reposContract(
  name: string,
  setup: () => Promise<{
    repos: Repos
    queue: QueuePort
    jobs(): Promise<ReconcileJob[]>
    close(): Promise<void>
  }>,
) {
  describe(`${name}: shared repository contract`, () => {
    let harness: Awaited<ReturnType<typeof setup>>
    beforeEach(async () => {
      harness = await setup()
    })
    afterEach(async () => {
      await harness?.close()
    })
    const job: ReconcileJob = {
      task_id: 'task-1',
      owner_id: 'owner-1',
      reason: 'command',
      dedupe_key: 'job-1',
      not_before: null,
    }
    const event = {
      task_id: 'task-1',
      kind: 'task_created' as const,
      actor: { id: 'owner-1', kind: 'owner' as const },
      payload: {},
      dedupe_key: 'event-1',
      created_at: epoch,
    }
    async function seed() {
      await harness.repos.withTx((tx) => harness.repos.insertTask(tx, taskFixture()))
    }
    it('commits task, event and queue atomically; rollback exposes none', async () => {
      const { repos, queue } = harness
      await expect(
        repos.withTx(async (tx) => {
          await repos.insertTask(tx, taskFixture())
          await repos.appendEvent(tx, event)
          await queue.enqueue(tx, job)
          throw new Error('rollback')
        }),
      ).rejects.toThrow('rollback')
      await repos.withTx(async (tx) => {
        expect(await repos.getTask(tx, 'task-1', 'owner-1', false)).toBeNull()
        expect((await repos.events(tx, 'task-1', {})).items).toEqual([])
      })
      expect(await harness.jobs()).toEqual([])
      await repos.withTx(async (tx) => {
        await repos.insertTask(tx, taskFixture())
        await repos.appendEvent(tx, event)
        await queue.enqueue(tx, job)
      })
      expect(await harness.jobs()).toEqual([job])
    })
    it('filters owners and uses compare-and-swap for task updates', async () => {
      await seed()
      const { repos } = harness
      await repos.withTx(async (tx) => {
        expect(await repos.getTask(tx, 'task-1', 'other', true)).toBeNull()
        expect(await repos.getDetail(tx, 'other', 'task-1')).toBeNull()
        expect(await repos.saveTask(tx, taskFixture({ version: 1, title: 'Updated' }), 0)).toBe(
          true,
        )
        expect(await repos.saveTask(tx, taskFixture({ version: 1, title: 'Stale' }), 0)).toBe(false)
        expect((await repos.getTask(tx, 'task-1', 'owner-1', false))?.title).toBe('Updated')
      })
    })
    it('does not leak mutations through returned objects', async () => {
      await seed()
      await harness.repos.withTx(async (tx) => {
        const row = await harness.repos.getTask(tx, 'task-1', 'owner-1', false)
        if (!row) throw new Error('missing')
        row.title = 'Changed outside repo'
        expect((await harness.repos.getTask(tx, 'task-1', 'owner-1', false))?.title).toBe(
          'Example task',
        )
      })
    })
    it('claims only one command and keeps deduplicated events monotonic', async () => {
      await seed()
      const { repos } = harness
      await repos.withTx(async (tx) => {
        const command = {
          scope_key: 'task-1',
          request_id: 'request-1',
          payload_hash: 'hash',
          actor: event.actor,
          status: 'pending' as const,
          response: null,
          created_at: epoch,
          completed_at: null,
        }
        expect(await repos.claimCommand(tx, command)).toBe(true)
        expect(await repos.claimCommand(tx, command)).toBe(false)
        await repos.saveCommand(tx, {
          ...command,
          status: 'accepted',
          response: { ok: true },
          completed_at: epoch,
        })
        expect((await repos.getCommand(tx, 'task-1', 'request-1'))?.status).toBe('accepted')
        const first = await repos.appendEvent(tx, event)
        expect(await repos.appendEvent(tx, event)).toEqual(first)
        const next = await repos.appendEvent(tx, { ...event, dedupe_key: 'event-2' })
        expect(BigInt(next.id)).toBeGreaterThan(BigInt(first.id))
      })
    })
    it('keeps unknown runs active and permits a new run only after terminal', async () => {
      await seed()
      const { repos } = harness
      await repos.withTx(async (tx) => {
        const run = runFixture({ status: 'unknown' })
        expect(await repos.insertRun(tx, run)).toBe(true)
        expect(await repos.insertRun(tx, runFixture({ id: 'run-2', dispatch_key: 'key-2' }))).toBe(
          false,
        )
        expect(await repos.activeRuns(tx, 'task-1')).toHaveLength(1)
        expect(
          await repos.saveRun(tx, { ...run, status: 'interrupted', applied_exec_seq: 1 }, 0),
        ).toBe(true)
        expect(await repos.saveRun(tx, { ...run, status: 'running', applied_exec_seq: 2 }, 1)).toBe(
          false,
        )
        expect(await repos.insertRun(tx, runFixture({ id: 'run-2', dispatch_key: 'key-2' }))).toBe(
          true,
        )
      })
    })
    it('enforces global dispatch/execution uniqueness and separate member slots', async () => {
      await seed()
      const { repos } = harness
      await repos.withTx(async (tx) => {
        await repos.insertWorkItem(tx, workItemFixture())
        expect(await repos.insertRun(tx, runFixture({ execution_id: 'exec-1' }))).toBe(true)
        expect(
          await repos.insertRun(
            tx,
            runFixture({
              id: 'member',
              work_item_id: 'item-1',
              kind: 'member',
              dispatch_key: 'key-2',
              execution_id: 'exec-1',
            }),
          ),
        ).toBe(false)
        expect(
          await repos.insertRun(
            tx,
            runFixture({
              id: 'member',
              work_item_id: 'item-1',
              kind: 'member',
              dispatch_key: 'key-2',
              execution_id: 'exec-2',
            }),
          ),
        ).toBe(true)
        expect(
          await repos.insertRun(
            tx,
            runFixture({
              id: 'member-2',
              work_item_id: 'item-1',
              kind: 'member',
              dispatch_key: 'key-3',
            }),
          ),
        ).toBe(false)
      })
    })
    it('rejects stale run sequence and stale resource lease owner', async () => {
      await seed()
      const { repos } = harness
      await repos.withTx(async (tx) => {
        await repos.insertRun(tx, runFixture({ applied_exec_seq: 3 }))
        expect(await repos.saveRun(tx, runFixture({ applied_exec_seq: 2 }), 3)).toBe(false)
        expect(await repos.saveRun(tx, runFixture({ applied_exec_seq: 4 }), 2)).toBe(false)
        await repos.insertResource(
          tx,
          resourceFixture({ op_id: 'new-op', version: 2, state: 'uncertain' }),
        )
        const resource = resourceFixture({ op_id: 'new-op', version: 3, state: 'ready' })
        expect(await repos.saveResource(tx, resource, 'old-op', 2)).toBe(false)
        expect(await repos.saveResource(tx, resource, 'new-op', 1)).toBe(false)
        expect(await repos.saveResource(tx, resource, 'new-op', 2)).toBe(true)
      })
    })
    it('enforces resource NULL-slot uniqueness even for released resources', async () => {
      await seed()
      const { repos } = harness
      await repos.withTx((tx) => repos.insertResource(tx, resourceFixture({ state: 'released' })))
      await expect(
        repos.withTx((tx) => repos.insertResource(tx, resourceFixture({ id: 'duplicate' }))),
      ).rejects.toThrow()
      await repos.withTx(async (tx) => {
        await repos.insertResource(
          tx,
          resourceFixture({ id: 'orphan', state: 'orphan', replaced_by: 'resource-1' }),
        )
        expect(await repos.resources(tx, 'task-1')).toHaveLength(2)
      })
    })
    it('rolls back updates and settings as well as inserts', async () => {
      await seed()
      const { repos } = harness
      await expect(
        repos.withTx(async (tx) => {
          await repos.saveTask(tx, taskFixture({ version: 1 }), 0)
          const settings = await repos.getSettings(tx, true)
          await repos.saveSettings(tx, { ...settings, version: 1, lifecycle: 'draining' }, 0)
          throw new Error('rollback')
        }),
      ).rejects.toThrow('rollback')
      await repos.withTx(async (tx) => {
        expect((await repos.getTask(tx, 'task-1', 'owner-1', false))?.version).toBe(0)
        expect((await repos.getSettings(tx, false)).lifecycle).toBe('active')
      })
    })
    it('preserves all seven columns and filtered totals across pagination', async () => {
      const { repos } = harness
      await repos.withTx(async (tx) => {
        for (let n = 0; n < 3; n++)
          await repos.insertTask(tx, taskFixture({ id: `task-${n}`, priority: 'urgent' }))
        await repos.insertTask(tx, taskFixture({ id: 'private', owner_id: 'other' }))
      })
      await repos.withTx(async (tx) => {
        const board = await repos.listTasks(tx, 'owner-1', {
          priority: 'urgent',
          columns: { backlog: { limit: 1 } },
        })
        expect(Object.keys(board.columns)).toHaveLength(7)
        expect(board.metrics.tasks).toBe(3)
        expect(board.columns.backlog.total).toBe(3)
        expect(board.columns.backlog.items).toHaveLength(1)
        const cursor = board.columns.backlog.next_cursor
        expect(cursor).not.toBeNull()
        const next = await repos.listTasks(tx, 'owner-1', {
          priority: 'urgent',
          columns: { backlog: { limit: 1, cursor: cursor ?? undefined } },
        })
        expect(next.columns.backlog.items[0].task.id).not.toBe(
          board.columns.backlog.items[0].task.id,
        )
      })
    })
    it('binds sessions uniquely and consumes task-scoped inputs once', async () => {
      await seed()
      const { repos } = harness
      await repos.withTx(async (tx) => {
        await repos.insertRun(tx, runFixture())
        const binding = {
          session_id: 'session-1',
          task_id: 'task-1',
          work_item_id: null,
          workspace_id: 'workspace-1',
          role: 'coordinator' as const,
          current_run_id: 'run-1',
          created_at: epoch,
        }
        await repos.bindSession(tx, binding)
        expect(await repos.getSession(tx, 'session-1')).toEqual(binding)
        await repos.insertInput(tx, {
          id: 'input-1',
          task_id: 'task-1',
          actor_id: 'owner-1',
          request_id: 'request-1',
          text: 'More context',
          created_at: epoch,
          consumed_by_run_id: null,
        })
        expect(await repos.pendingInputs(tx, 'task-1')).toHaveLength(1)
        await repos.consumeInputs(tx, 'task-1', ['input-1'], 'run-1')
        expect(await repos.pendingInputs(tx, 'task-1')).toHaveLength(0)
      })
    })
    it('rejects transaction reuse after completion', async () => {
      let escaped!: Tx
      await harness.repos.withTx(async (tx) => {
        escaped = tx
      })
      await expect(harness.repos.getSettings(escaped, false)).rejects.toThrow()
    })
    it('supports WorkItem CAS, artifacts and owner-preserving sweep pages', async () => {
      await seed()
      const { repos } = harness
      await repos.withTx(async (tx) => {
        await repos.insertWorkItem(tx, workItemFixture())
        expect(
          await repos.saveWorkItem(tx, workItemFixture({ version: 1, status: 'submitted' }), 0),
        ).toBe(true)
        expect(await repos.saveWorkItem(tx, workItemFixture({ version: 2 }), 0)).toBe(false)
        expect((await repos.getWorkItem(tx, 'item-1'))?.status).toBe('submitted')
        expect((await repos.workItems(tx, 'task-1', {})).total).toBe(1)
        await repos.insertRun(tx, runFixture())
        await repos.insertArtifact(tx, {
          id: 'artifact-1',
          task_id: 'task-1',
          work_item_id: null,
          run_id: 'run-1',
          path: '/task-1/run-1/result.txt',
          checksum: `sha256:${'a'.repeat(64)}`,
          size_bytes: 10,
          media_type: 'text/plain',
          created_at: epoch,
        })
        expect((await repos.artifacts(tx, 'task-1', {})).items[0].run_id).toBe('run-1')
        await repos.saveTask(tx, taskFixture({ status: 'blocked', version: 1 }), 0)
        expect((await repos.unsettledTasks(tx, {})).items).toContainEqual({
          id: 'task-1',
          owner_id: 'owner-1',
        })
        const settings = await repos.getSettings(tx, true)
        expect(await repos.saveSettings(tx, { ...settings, version: 1 }, 99)).toBe(false)
      })
    })
  })
}
