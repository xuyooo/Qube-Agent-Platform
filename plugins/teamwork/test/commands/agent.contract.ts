import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { McpSessionContext } from '../../../../internal/types/plugin-extensions.js'
import * as C from '../../contracts/index.js'
import type { QueuePort, Repos } from '../../server/ports.js'
import { epoch, resourceFixture, runFixture, taskFixture } from '../mocks/fixtures.js'
import { principal, setup } from './support.js'

export const agentContext: McpSessionContext = {
  principal: { id: 'owner-1', role: 'user' },
  workspace_id: 'workspace-1',
  session_id: 'session-1',
  execution_id: 'execution-1',
  ownership: { turn_owner: 'orchestrator', owner: { owner_id: 'owner-1', owner_ref: 'task-1' } },
}
export const agentInput: C.ReportInput = {
  request_id: 'report-1',
  expected_version: 0,
  run_ref: { task_id: 'task-1', run_id: 'run-1', session_id: 'session-1', dispatch_epoch: 0 },
  result: {
    run_id: 'run-1',
    summary: 'Delivered',
    artifact_ids: [],
    criteria_evidence: [{ criterion: 'Deliver evidence', evidence: 'Checked' }],
    digest: `sha256:${'0'.repeat(64)}`,
    submitted_at: epoch,
  },
}
export async function seedAgent(repos: Repos) {
  await repos.withTx(async (tx) => {
    await repos.insertTask(tx, taskFixture({ status: 'in_progress' }))
    await repos.insertRun(
      tx,
      runFixture({ status: 'running', session_id: 'session-1', execution_id: 'execution-1' }),
    )
    await repos.bindSession(tx, {
      session_id: 'session-1',
      task_id: 'task-1',
      work_item_id: null,
      workspace_id: 'workspace-1',
      role: 'coordinator',
      current_run_id: 'run-1',
      created_at: epoch,
    })
  })
}
export function agentContract(
  name: string,
  ports: () => Promise<{ repos: Repos; queue: QueuePort; close?(): Promise<void> }>,
) {
  describe(name, () => {
    let h: ReturnType<typeof setup>
    let close: (() => Promise<void>) | undefined
    beforeEach(async () => {
      const p = await ports()
      close = p.close
      h = setup(p)
      await seedAgent(h.repos)
    }, 120000)
    afterEach(async () => {
      await close?.()
      vi.restoreAllMocks()
    }, 120000)
    const report = () => h.machine.agentCommands.report(agentContext, agentInput)
    const task = () => h.service.get(principal, 'task-1')
    it('report records true agent audit and result only; submit reuses T1 transition', async () => {
      await report()
      expect((await task()).task).toMatchObject({
        version: 1,
        status: 'in_progress',
        control_intent: 'none',
        dispatch_epoch: 0,
        result_run_id: null,
      })
      const input = { ...agentInput, request_id: 'review', expected_version: 1 }
      const result = await h.machine.agentCommands.submitReview(agentContext, input)
      expect(result.status).toBe('accepted')
      expect(await h.machine.agentCommands.submitReview(agentContext, input)).toEqual(result)
      expect((await task()).task).toMatchObject({
        version: 2,
        control_intent: 'submit_review',
        dispatch_epoch: 1,
      })
      await h.repos.withTx(async (tx) => {
        expect(await h.repos.getRun(tx, 'run-1')).toMatchObject({
          status: 'running',
          applied_exec_seq: 0,
          result: input.result,
        })
        expect((await h.repos.getCommand(tx, 'task:task-1', 'review'))?.actor).toEqual({
          id: 'session-1',
          kind: 'agent',
        })
        expect(
          (await h.repos.events(tx, 'task-1', {})).items.every((e) => e.actor.kind === 'agent'),
        ).toBe(true)
      })
      expect(h.resources.sealScript.calls).toHaveLength(0)
    })
    it('replays report durably, rejects changed payload, actor collision and stale version', async () => {
      const first = await report()
      expect(await report()).toEqual(first)
      await expect(
        h.machine.agentCommands.report(agentContext, {
          ...agentInput,
          result: { ...agentInput.result, summary: 'different' },
        }),
      ).rejects.toMatchObject({ body: { code: 'idempotency_conflict' } })
      await expect(
        h.machine.agentCommands.report(agentContext, { ...agentInput, request_id: 'new' }),
      ).rejects.toMatchObject({ body: { code: 'version_conflict' } })
      await expect(
        h.service.commands(principal, 'task-1', {
          command: 'set_priority',
          priority: 'high',
          request_id: 'report-1',
          expected_version: 1,
        }),
      ).rejects.toMatchObject({ body: { code: 'idempotency_conflict' } })
    })
    it('ten concurrent identical submissions persist one transition', async () => {
      const results = await Promise.all(
        Array.from({ length: 10 }, () =>
          h.machine.agentCommands.submitReview(agentContext, agentInput),
        ),
      )
      expect(results.every((r) => r.version === 1)).toBe(true)
      expect((await task()).task.dispatch_epoch).toBe(1)
      expect(
        await h.repos.withTx(async (tx) => (await h.repos.events(tx, 'task-1', {})).total),
      ).toBe(1)
    })
    it.each([
      { principal: { id: 'other', role: 'admin' as const } },
      { ownership: { turn_owner: 'chat' as const } },
      { workspace_id: 'other' },
      { session_id: 'other' },
      { execution_id: 'other' },
      { execution_id: null },
      {
        ownership: {
          turn_owner: 'orchestrator' as const,
          owner: { owner_id: 'other', owner_ref: 'task-1' },
        },
      },
    ])('rejects forged or stale Host context before any replay %j', async (patch) => {
      await report()
      const lookup = vi.spyOn(h.repos, 'getCommand')
      await expect(
        h.machine.agentCommands.report({ ...agentContext, ...patch }, agentInput),
      ).rejects.toMatchObject({ body: { code: 'not_found' } })
      expect(lookup).not.toHaveBeenCalled()
    })
    it.each(['succeeded', 'failed', 'interrupted', 'unknown', 'queued', 'starting'] as const)(
      'rejects %s turn before replay',
      async (status) => {
        await report()
        await h.repos.withTx(async (tx) => {
          const run = (await h.repos.getRun(tx, 'run-1'))!
          await h.repos.saveRun(tx, { ...run, status, applied_exec_seq: 1 }, 0)
        })
        const lookup = vi.spyOn(h.repos, 'getCommand')
        await expect(report()).rejects.toMatchObject({ body: { code: 'invalid_transition' } })
        expect(lookup).not.toHaveBeenCalled()
      },
    )
    it.each(['pause', 'cancel'] as const)('rejects %s control before replay', async (control) => {
      await report()
      await h.service.commands(principal, 'task-1', {
        command: control,
        expected_version: 1,
        request_id: control,
      })
      await expect(report()).rejects.toMatchObject({ body: { code: 'invalid_transition' } })
    })
    it('post-submit epoch permits only original submit replay, not new commands', async () => {
      await h.machine.agentCommands.submitReview(agentContext, agentInput)
      await expect(
        h.machine.agentCommands.submitReview(agentContext, { ...agentInput, request_id: 'new' }),
      ).rejects.toMatchObject({ body: { code: 'invalid_transition' } })
      await expect(report()).rejects.toMatchObject({ body: { code: 'invalid_transition' } })
      await expect(
        h.machine.agentCommands.submitReview(agentContext, {
          ...agentInput,
          run_ref: { ...agentInput.run_ref, dispatch_epoch: 1 },
        }),
      ).rejects.toMatchObject({ body: { code: 'not_found' } })
    })
    it('older attempt cannot replay even if the Session binding still points to it', async () => {
      await report()
      await h.repos.withTx(async (tx) => {
        const run = (await h.repos.getRun(tx, 'run-1'))!
        await h.repos.saveRun(tx, { ...run, status: 'succeeded', applied_exec_seq: 1 }, 0)
        await h.repos.insertRun(tx, runFixture({ id: 'run-2', attempt: 2, dispatch_key: 'next' }))
      })
      await expect(report()).rejects.toMatchObject({ body: { code: 'not_found' } })
    })
    it.each([
      { role: 'member' as const },
      { current_run_id: 'another-run' },
      { workspace_id: 'another-workspace' },
      { work_item_id: 'another-item' },
    ])('checks persisted Session binding before replay %j', async (patch) => {
      await report()
      const read = h.repos.getSession.bind(h.repos)
      vi.spyOn(h.repos, 'getSession').mockImplementation(async (tx, id) => {
        const b = await read(tx, id)
        return b && { ...b, ...patch }
      })
      await expect(report()).rejects.toMatchObject({ body: { code: 'not_found' } })
    })
    it.each(['report', 'submitReview'] as const)(
      'rejects unregistered artifact in %s atomically',
      async (method) => {
        await expect(
          h.machine.agentCommands[method](agentContext, {
            ...agentInput,
            result: { ...agentInput.result, artifact_ids: ['missing'] },
          }),
        ).rejects.toMatchObject({ body: { code: 'invalid_transition' } })
        expect((await task()).task.version).toBe(0)
        expect(
          await h.repos.withTx((tx) =>
            h.repos.getCommand(tx, 'task:task-1', agentInput.request_id),
          ),
        ).toBeNull()
      },
    )
    it('allows waiting_input and locks Settings then Task before replay lookup', async () => {
      await h.repos.withTx(async (tx) => {
        const run = (await h.repos.getRun(tx, 'run-1'))!
        await h.repos.saveRun(tx, { ...run, status: 'waiting_input', applied_exec_seq: 1 }, 0)
      })
      const settings = vi.spyOn(h.repos, 'getSettings')
      const getTask = vi.spyOn(h.repos, 'getTask')
      const replay = vi.spyOn(h.repos, 'getCommand')
      await report()
      expect(settings.mock.calls[0][1]).toBe(true)
      expect(getTask.mock.calls[0].slice(1)).toEqual(['task-1', 'owner-1', true])
      expect(settings.mock.invocationCallOrder[0]).toBeLessThan(getTask.mock.invocationCallOrder[0])
      expect(getTask.mock.invocationCallOrder[0]).toBeLessThan(replay.mock.invocationCallOrder[0])
    })
    it('disabled lifecycle rejects writes; draining allows existing turn', async () => {
      await h.repos.withTx(async (tx) => {
        const s = await h.repos.getSettings(tx, true)
        await h.repos.saveSettings(
          tx,
          { ...s, lifecycle: 'disabled', version: s.version + 1 },
          s.version,
        )
      })
      await expect(report()).rejects.toMatchObject({ body: { code: 'invalid_transition' } })
      await h.repos.withTx(async (tx) => {
        const s = await h.repos.getSettings(tx, true)
        await h.repos.saveSettings(
          tx,
          { ...s, lifecycle: 'draining', version: s.version + 1 },
          s.version,
        )
      })
      await report()
    })
    it('queue failure rolls back result, task, command and event', async () => {
      const enqueue = h.queue.enqueue.bind(h.queue)
      vi.spyOn(h.queue, 'enqueue').mockImplementation(async (tx, job) => {
        await enqueue(tx, job)
        throw new Error('rollback')
      })
      await expect(report()).rejects.toThrow('rollback')
      await h.repos.withTx(async (tx) => {
        expect((await h.repos.getRun(tx, 'run-1'))?.result).toBeNull()
        expect((await h.repos.getTask(tx, 'task-1', 'owner-1', false))?.version).toBe(0)
        expect(await h.repos.getCommand(tx, 'task:task-1', agentInput.request_id)).toBeNull()
        expect((await h.repos.events(tx, 'task-1', {})).total).toBe(0)
      })
    })
    it('registers explicit unverified metadata with server-owned path and identity', async () => {
      await h.repos.withTx((tx) =>
        h.repos.insertResource(
          tx,
          resourceFixture({
            state: 'ready',
            observed_mode: 'read_write',
            external_id: 'share-1',
            workspace_id: 'workspace-1',
            type: 'mount',
          }),
        ),
      )
      const input: C.RegisterArtifactInput = {
        request_id: 'artifact',
        expected_version: 0,
        run_ref: agentInput.run_ref,
        relative_path: 'result.txt',
        checksum: `sha256:${'0'.repeat(64)}`,
        size_bytes: 3,
        media_type: 'text/plain',
      }
      const result = await h.machine.agentCommands.registerArtifact(agentContext, input)
      expect(result.artifact).toMatchObject({
        task_id: 'task-1',
        run_id: 'run-1',
        work_item_id: null,
        size_bytes: 3,
      })
      expect(result.artifact.path).toMatch(
        /^\/mnt\/teamwork\/tw-[a-f0-9]+\/runs\/[a-f0-9]+\/result.txt$/,
      )
      expect(await h.machine.agentCommands.registerArtifact(agentContext, input)).toEqual(result)
      await expect(
        h.machine.agentCommands.registerArtifact(agentContext, {
          ...input,
          request_id: 'duplicate',
          expected_version: 1,
        }),
      ).rejects.toMatchObject({ body: { code: 'invalid_transition' } })
      await h.machine.agentCommands.report(agentContext, {
        ...agentInput,
        expected_version: 1,
        result: { ...agentInput.result, artifact_ids: [result.artifact.id] },
      })
      expect((await task()).task.control_intent).toBe('none')
    })
    it.each(['../escape', 'dir/../file', '/absolute', 'a\\b', 'a%2fb', './file'])(
      'rejects artifact path %s',
      async (relative_path) => {
        expect(
          C.RegisterArtifactInputSchema.safeParse({
            request_id: 'a',
            expected_version: 0,
            run_ref: agentInput.run_ref,
            relative_path,
            checksum: `sha256:${'0'.repeat(64)}`,
            size_bytes: 1,
            media_type: 'text/plain',
          }).success,
        ).toBe(false)
      },
    )
  })
}
