import { beforeEach, describe, expect, it } from 'vitest'
import type { QueuePort, Repos } from '../../server/ports.js'
import { epoch, resourceFixture, runFixture, taskFixture } from '../mocks/fixtures.js'
import { principal, setup } from './support.js'

export function reviewContract(
  name: string,
  ports: () => Promise<{ repos: Repos; queue: QueuePort }>,
) {
  describe(name, () => {
    let h: ReturnType<typeof setup>
    const submission = {
      run_id: 'run-1',
      summary: 'Done',
      artifact_ids: [],
      criteria_evidence: [{ criterion: 'Deliver evidence', evidence: 'Checked' }],
      digest: 'digest-1',
      submitted_at: epoch,
    }
    const resource = resourceFixture({
      workspace_id: 'workspace-1',
      type: 'mount',
      state: 'sealed',
      observed_mode: 'read_only',
      external_id: 'share-1',
      op_id: 'seal-1',
    })
    const accept = {
      command: 'accept' as const,
      expected_version: 0,
      request_id: 'accept',
      result_run_id: 'run-1',
      submission_digest: 'digest-1',
    }
    beforeEach(async () => {
      h = setup(await ports())
      await h.repos.withTx(async (tx) => {
        await h.repos.insertTask(tx, taskFixture({ status: 'in_review' }))
        await h.repos.insertRun(tx, runFixture({ status: 'succeeded', result: submission }))
        const task = (await h.repos.getTask(tx, 'task-1', 'owner-1', true))!
        await h.repos.saveTask(tx, { ...task, result_run_id: 'run-1', version: 1 }, 0)
        await h.repos.insertResource(tx, resource)
      })
    })
    const runAccept = (patch = {}) =>
      h.service.commands(principal, 'task-1', { ...accept, expected_version: 1, ...patch })
    it('verifies outside transaction, binds result and persists accepted response', async () => {
      h.resources.verifyScript.next(async (input) => {
        expect(input.submission.digest).toBe('digest-1')
        // This would deadlock with F1 if verify were holding the command Tx.
        expect(
          await h.repos.withTx((tx) => h.repos.getTask(tx, 'task-1', 'owner-1', false)),
        ).not.toBeNull()
        return { state: 'ready', resources: [resource], evidence: null }
      })
      const response = await runAccept()
      expect((await h.service.get(principal, 'task-1')).task.status).toBe('done')
      expect(await runAccept()).toEqual(response)
      expect(h.resources.verifyScript.calls).toHaveLength(1)
    })
    it('rejects mismatched run or digest before trusted verification', async () => {
      await expect(runAccept({ result_run_id: 'foreign' })).rejects.toMatchObject({
        body: { code: 'invalid_transition' },
      })
      await expect(runAccept({ submission_digest: 'tampered' })).rejects.toMatchObject({
        body: { code: 'invalid_transition' },
      })
      expect(h.resources.verifyScript.calls).toHaveLength(0)
    })
    it('rejects direct unverified state machine acceptance', async () => {
      await expect(
        h.repos.withTx(async (tx) =>
          h.machine.apply(
            tx,
            (await h.repos.getTask(tx, 'task-1', 'owner-1', true))!,
            { ...accept, expected_version: 1 },
            principal.actor,
          ),
        ),
      ).rejects.toMatchObject({ body: { code: 'invalid_transition' } })
    })
    it('failed digest or permission verification blocks rather than completes', async () => {
      h.resources.verifyScript.returns({ state: 'blocked', resources: [resource], evidence: null })
      await runAccept()
      expect((await h.service.get(principal, 'task-1')).task).toMatchObject({
        status: 'blocked',
        blocked_reason: { code: 'review_failed' },
      })
    })
    it('foreign resource verification cannot complete a task', async () => {
      h.resources.verifyScript.returns({
        state: 'ready',
        resources: [{ ...resource, task_id: 'foreign' }],
        evidence: null,
      })
      await runAccept()
      expect((await h.service.get(principal, 'task-1')).task.status).toBe('blocked')
    })
    it('rechecks task version after external verification', async () => {
      h.resources.verifyScript.next(async () => {
        await h.service.commands(principal, 'task-1', {
          command: 'cancel',
          request_id: 'cancel',
          expected_version: 1,
        })
        return { state: 'ready', resources: [resource], evidence: null }
      })
      await expect(runAccept()).rejects.toMatchObject({ body: { code: 'version_conflict' } })
      expect((await h.service.get(principal, 'task-1')).task.control_intent).toBe('cancel')
    })
    it('rechecks resource version and operation even without a task version change', async () => {
      h.resources.verifyScript.next(async () => {
        await h.repos.withTx((tx) =>
          h.repos.saveResource(tx, { ...resource, version: 1, op_id: 'new-op' }, resource.op_id, 0),
        )
        return { state: 'ready', resources: [resource], evidence: null }
      })
      await expect(runAccept()).rejects.toMatchObject({ body: { code: 'version_conflict' } })
      expect((await h.service.get(principal, 'task-1')).task.status).toBe('in_review')
    })
    it('rechecks current submission even without a task version change', async () => {
      h.resources.verifyScript.next(async () => {
        await h.repos.withTx(async (tx) => {
          const run = (await h.repos.getRun(tx, 'run-1'))!
          await h.repos.saveRun(
            tx,
            { ...run, result: { ...submission, digest: 'new-digest' } },
            run.applied_exec_seq,
          )
        })
        return { state: 'ready', resources: [resource], evidence: null }
      })
      await expect(runAccept()).rejects.toMatchObject({ body: { code: 'invalid_transition' } })
    })
    it('does not accept on verifier transport errors; same request can retry', async () => {
      h.resources.verifyScript.fails(new Error('AFS unavailable'))
      await expect(runAccept()).rejects.toThrow('AFS unavailable')
      h.resources.verifyScript.returns({ state: 'ready', resources: [resource], evidence: null })
      await runAccept()
      expect((await h.service.get(principal, 'task-1')).task.status).toBe('done')
    })
    it('resource CAS failure rolls back completion and leaves the request retryable', async () => {
      h.resources.verifyScript.returns({ state: 'ready', resources: [resource], evidence: null })
      const save = h.repos.saveResource.bind(h.repos)
      h.repos.saveResource = async () => false
      await expect(runAccept()).rejects.toMatchObject({ body: { code: 'version_conflict' } })
      expect((await h.service.get(principal, 'task-1')).task.status).toBe('in_review')
      h.repos.saveResource = save
      h.resources.verifyScript.returns({ state: 'ready', resources: [resource], evidence: null })
      await runAccept()
      expect((await h.service.get(principal, 'task-1')).task.status).toBe('done')
    })
  })
}
