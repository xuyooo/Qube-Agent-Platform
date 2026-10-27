import { beforeEach, describe, expect, it } from 'vitest'
import type { ReconcileJob } from '../../contracts/index.js'
import type { QueuePort, Repos } from '../../server/ports.js'
import { epoch, resourceFixture, runFixture, taskFixture } from '../mocks/fixtures.js'
import { draft, principal, setup } from './support.js'

export function commandContract(
  name: string,
  ports: () => Promise<{ repos: Repos; queue: QueuePort; jobs(): Promise<ReconcileJob[]> }>,
) {
  describe(name, () => {
    let h: ReturnType<typeof setup>
    let jobs: () => Promise<ReconcileJob[]>
    beforeEach(async () => {
      const p = await ports()
      h = setup(p)
      jobs = p.jobs
    })
    const seed = async (patch: Parameters<typeof taskFixture>[0] = {}) =>
      h.repos.withTx((tx) => h.repos.insertTask(tx, taskFixture(patch)))
    const command = (value: Parameters<typeof h.service.commands>[2]) =>
      h.service.commands(principal, 'task-1', value)
    it('creates backlog without resources, runs or wakeups; persists original create response', async () => {
      const created = await h.service.create(principal, draft)
      expect(created.task.status).toBe('backlog')
      expect(created.task.priority).toBe('normal')
      expect(await jobs()).toEqual([])
      expect(h.resources.prepareScript.calls).toHaveLength(0)
      expect(await h.service.create(principal, { ...draft, priority: 'normal' })).toEqual(created)
      await expect(
        h.service.create(principal, { ...draft, title: 'Changed' }),
      ).rejects.toMatchObject({ body: { code: 'idempotency_conflict' } })
    })
    it('checks owner authorization before command replay', async () => {
      await seed()
      const input = {
        command: 'set_priority' as const,
        priority: 'high' as const,
        expected_version: 0,
        request_id: 'p',
      }
      await command(input)
      await expect(
        h.service.commands(
          { actor: { id: 'other', kind: 'owner' }, ownerId: 'other' },
          'task-1',
          input,
        ),
      ).rejects.toMatchObject({ body: { status: 404 } })
      await expect(
        h.service.commands(
          { actor: { id: 'owner-1', kind: 'agent' }, ownerId: 'owner-1' },
          'task-1',
          input,
        ),
      ).rejects.toMatchObject({ body: { status: 404 } })
    })
    it('replays durable response before version checks and rejects changed payload', async () => {
      await seed()
      const input = {
        command: 'set_priority' as const,
        priority: 'high' as const,
        expected_version: 0,
        request_id: 'p',
      }
      const first = await command(input)
      await command({ ...input, expected_version: 1, request_id: 'p2', priority: 'low' })
      expect(await command(input)).toEqual(first)
      await expect(command({ ...input, priority: 'urgent' })).rejects.toMatchObject({
        body: { code: 'idempotency_conflict' },
      })
      await expect(command({ ...input, request_id: 'new' })).rejects.toMatchObject({
        body: { code: 'version_conflict' },
      })
    })
    it('concurrent duplicate start applies once with one durable queue message', async () => {
      await seed()
      h.lifecycle.canStartScript.returns({ allowed: true })
      const input = { command: 'start' as const, expected_version: 0, request_id: 'start' }
      const responses = await Promise.all(Array.from({ length: 10 }, () => command(input)))
      expect(responses.every((r) => r.version === 1 && r.status === 'accepted')).toBe(true)
      expect(await jobs()).toHaveLength(1)
      const detail = await h.service.get(principal, 'task-1')
      expect(detail.task.status).toBe('ready')
      expect(detail.task.workflow_snapshot?.digest).toBe('template-digest')
    })
    it('rolls command, state, event and queue back together after enqueue failure', async () => {
      await seed()
      const enqueue = h.queue.enqueue.bind(h.queue)
      h.queue.enqueue = async (tx, job) => {
        await enqueue(tx, job)
        throw new Error('after enqueue')
      }
      await expect(
        command({ command: 'cancel', expected_version: 0, request_id: 'cancel' }),
      ).rejects.toThrow('after enqueue')
      await h.repos.withTx(async (tx) => {
        expect((await h.repos.getTask(tx, 'task-1', 'owner-1', false))?.version).toBe(0)
        expect(await h.repos.getCommand(tx, 'task:task-1', 'cancel')).toBeNull()
        expect((await h.repos.events(tx, 'task-1', {})).total).toBe(0)
      })
      expect(await jobs()).toEqual([])
    })
    it.each(['pause', 'cancel'] as const)(
      'persists %s intent and epoch without pretending stopped',
      async (name) => {
        await seed({ status: 'in_progress' })
        await h.repos.withTx((tx) => h.repos.insertRun(tx, runFixture({ status: 'running' })))
        await command({ command: name, expected_version: 0, request_id: name })
        const detail = await h.service.get(principal, 'task-1')
        expect(detail.task).toMatchObject({
          status: 'in_progress',
          control_intent: name,
          dispatch_epoch: 1,
        })
        expect(h.runs.interruptScript.calls).toHaveLength(0)
        expect(await jobs()).toHaveLength(1)
      },
    )
    it('refuses start while lifecycle drains', async () => {
      await seed()
      await h.repos.withTx(async (tx) => {
        const s = await h.repos.getSettings(tx, true)
        await h.repos.saveSettings(
          tx,
          { ...s, lifecycle: 'draining', version: s.version + 1 },
          s.version,
        )
      })
      await expect(
        command({ command: 'start', expected_version: 0, request_id: 's' }),
      ).rejects.toMatchObject({ body: { code: 'invalid_transition' } })
      expect(await jobs()).toEqual([])
    })
    it('unknown execution cannot be resumed; resolution does not project execution', async () => {
      await seed({
        status: 'blocked',
        control_intent: 'pause',
        blocked_reason: { code: 'paused', message: 'Pause', run_id: null, resource_id: null },
      })
      await h.repos.withTx((tx) =>
        h.repos.insertRun(tx, runFixture({ status: 'unknown', execution_id: 'e' })),
      )
      await expect(
        command({ command: 'resume', expected_version: 0, request_id: 'resume' }),
      ).rejects.toMatchObject({ body: { code: 'invalid_transition' } })
      await command({
        command: 'resolve_execution',
        expected_version: 0,
        request_id: 'resolve',
        run_id: 'run-1',
        outcome: 'failed',
        evidence: {
          actor: { id: 'forged', kind: 'system' },
          recorded_at: epoch,
          description: 'Confirmed stopped',
          references: ['incident:1'],
        },
      })
      const run = await h.repos.withTx((tx) => h.repos.getRun(tx, 'run-1'))
      expect(run).toMatchObject({
        status: 'unknown',
        applied_exec_seq: 0,
        pending_resolution: { evidence: { actor: principal.actor } },
      })
      expect(h.runs.resolveScript.calls).toHaveLength(0)
    })
    it('checks resource operation identity and persists evidence without making ready', async () => {
      await seed({ status: 'blocked' })
      await h.repos.withTx((tx) =>
        h.repos.insertResource(tx, resourceFixture({ state: 'uncertain', op_id: 'op' })),
      )
      const input = {
        command: 'resolve_resource' as const,
        request_id: 'resolve',
        expected_version: 0,
        resource_id: 'resource-1',
        op_id: 'wrong',
        evidence: {
          actor: principal.actor,
          recorded_at: epoch,
          description: 'Old operation disabled',
          references: ['proof:1'],
        },
      }
      await expect(command(input)).rejects.toMatchObject({ body: { code: 'invalid_transition' } })
      await command({ ...input, op_id: 'op' })
      expect((await h.repos.withTx((tx) => h.repos.resources(tx, 'task-1')))[0]).toMatchObject({
        state: 'resolved',
        version: 1,
      })
      expect((await h.service.get(principal, 'task-1')).task.status).toBe('blocked')
    })
    it('persists input and wakeup once without starting execution', async () => {
      await seed({ status: 'ready' })
      const input = { request_id: 'input', expected_version: 0, text: 'More context' }
      const response = await h.service.inputs(principal, 'task-1', input)
      expect(await h.service.inputs(principal, 'task-1', input)).toEqual(response)
      expect(await jobs()).toHaveLength(1)
      expect(await h.repos.withTx((tx) => h.repos.pendingInputs(tx, 'task-1'))).toHaveLength(1)
    })
  })
}
