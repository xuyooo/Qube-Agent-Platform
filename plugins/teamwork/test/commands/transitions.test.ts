import { beforeEach, expect, it } from 'vitest'
import {
  epoch,
  resourceFixture,
  runFixture,
  taskFixture,
  workItemFixture,
} from '../mocks/fixtures.js'
import { principal, setup } from './support.js'

let h: ReturnType<typeof setup>
beforeEach(() => {
  h = setup()
})
const seed = (patch: Parameters<typeof taskFixture>[0]) =>
  h.repos.withTx((tx) => h.repos.insertTask(tx, taskFixture(patch)))
const command = (value: Parameters<typeof h.service.commands>[2]) =>
  h.service.commands(principal, 'task-1', value)
it('updates drafts only in backlog and authorizes changed coordinator before replay', async () => {
  await seed({})
  const update = {
    command: 'update_draft' as const,
    request_id: 'edit',
    expected_version: 0,
    draft: { title: 'Edited', brief: 'Goal', acceptance: ['Check'], coordinator_id: 'workspace-2' },
  }
  await command(update)
  expect((await h.service.get(principal, 'task-1')).task.title).toBe('Edited')
  h.revokeWorkspace()
  await expect(command(update)).rejects.toMatchObject({ body: { status: 404 } })
})
it('resumes a confirmed pause, but not an uncertain resource', async () => {
  await seed({
    status: 'blocked',
    control_intent: 'pause',
    blocked_reason: { code: 'paused', message: 'Stopped', resource_id: null, run_id: null },
  })
  await h.repos.withTx((tx) => h.repos.insertResource(tx, resourceFixture({ state: 'uncertain' })))
  await expect(
    command({ command: 'resume', expected_version: 0, request_id: 'resume' }),
  ).rejects.toMatchObject({ body: { code: 'invalid_transition' } })
  await h.repos.withTx(async (tx) => {
    const r = (await h.repos.resources(tx, 'task-1'))[0]
    await h.repos.saveResource(tx, { ...r, state: 'ready', version: 1 }, r.op_id, 0)
  })
  h.lifecycle.canContinueScript.returns({ allowed: true })
  await command({ command: 'resume', expected_version: 0, request_id: 'resume' })
  expect((await h.service.get(principal, 'task-1')).task).toMatchObject({
    status: 'ready',
    control_intent: 'none',
  })
})
it('retry claims a fresh run/key without changing the terminal run', async () => {
  await seed({
    status: 'blocked',
    blocked_reason: {
      code: 'execution_failed',
      message: 'Failed safely',
      run_id: 'run-1',
      resource_id: null,
    },
  })
  const old = runFixture({
    status: 'failed',
    outcome_applied_at: epoch,
    failure: { code: 'not_sent', message: '', safe_to_retry: true },
  })
  await h.repos.withTx((tx) => h.repos.insertRun(tx, old))
  h.lifecycle.canContinueScript.returns({ allowed: true })
  h.runs.claimScript.next((tx, run) => h.repos.insertRun(tx, run))
  await command({ command: 'retry', request_id: 'retry', expected_version: 0, run_id: old.id })
  const rows = await h.repos.withTx((tx) => h.repos.runs(tx, 'task-1', {}))
  expect(rows.items.find((r) => r.id === old.id)).toEqual(old)
  expect(rows.items.find((r) => r.id !== old.id)).toMatchObject({
    status: 'queued',
    attempt: 2,
    execution_id: null,
    session_id: null,
    applied_exec_seq: 0,
  })
  expect(rows.items.find((r) => r.id !== old.id)?.dispatch_key).not.toBe(old.dispatch_key)
})
it('unsafe terminal failure cannot be retried', async () => {
  await seed({
    status: 'blocked',
    blocked_reason: {
      code: 'execution_failed',
      message: 'Side effects unknown',
      run_id: 'run-1',
      resource_id: null,
    },
  })
  await h.repos.withTx((tx) =>
    h.repos.insertRun(
      tx,
      runFixture({
        status: 'failed',
        outcome_applied_at: epoch,
        failure: { code: 'failure', message: '', safe_to_retry: false },
      }),
    ),
  )
  await expect(
    command({ command: 'retry', request_id: 'retry', expected_version: 0, run_id: 'run-1' }),
  ).rejects.toMatchObject({ body: { code: 'invalid_transition' } })
})
it('submit_review persists result and seal intent without pretending sealed or stopped', async () => {
  await seed({ status: 'in_progress' })
  await h.repos.withTx((tx) => h.repos.insertRun(tx, runFixture({ status: 'running' })))
  const submission = {
    run_id: 'run-1',
    summary: 'Review',
    artifact_ids: [],
    criteria_evidence: [{ criterion: 'Deliver evidence', evidence: 'Logs' }],
    digest: 'd',
    submitted_at: epoch,
  }
  await command({ command: 'submit_review', request_id: 'review', expected_version: 0, submission })
  expect((await h.service.get(principal, 'task-1')).task).toMatchObject({
    status: 'in_progress',
    control_intent: 'submit_review',
    result_run_id: 'run-1',
    dispatch_epoch: 1,
  })
  expect(await h.repos.withTx((tx) => h.repos.getRun(tx, 'run-1'))).toMatchObject({
    status: 'running',
    result: submission,
  })
  expect(h.resources.sealScript.calls).toHaveLength(0)
})
it('rejects submission with unaccepted required work', async () => {
  await seed({ status: 'in_progress' })
  await h.repos.withTx(async (tx) => {
    await h.repos.insertRun(tx, runFixture({ status: 'succeeded' }))
    await h.repos.insertWorkItem(tx, workItemFixture())
  })
  await expect(
    command({
      command: 'submit_review',
      request_id: 'review',
      expected_version: 0,
      submission: {
        run_id: 'run-1',
        summary: 'Review',
        artifact_ids: [],
        criteria_evidence: [],
        digest: 'd',
        submitted_at: epoch,
      },
    }),
  ).rejects.toMatchObject({ body: { code: 'invalid_transition' } })
})
it('rework retains historical result and blocks dispatch pending resource restoration', async () => {
  await seed({ status: 'in_review', result_run_id: 'run-1' })
  const result = {
    run_id: 'run-1',
    summary: 'Initial submission',
    artifact_ids: [],
    criteria_evidence: [],
    digest: 'd',
    submitted_at: epoch,
  }
  await h.repos.withTx((tx) => h.repos.insertRun(tx, runFixture({ status: 'succeeded', result })))
  const rework = {
    command: 'rework' as const,
    request_id: 'rework',
    expected_version: 0,
    reason: 'Missing evidence',
  }
  const response = await command(rework)
  expect(await command(rework)).toEqual(response)
  const detail = await h.service.get(principal, 'task-1')
  expect(detail.task).toMatchObject({
    status: 'blocked',
    result_run_id: null,
    blocked_reason: { code: 'waiting_resource' },
  })
  expect(detail.current_submission).toBeNull()
  await h.repos.withTx(async (tx) => {
    expect((await h.repos.getRun(tx, 'run-1'))?.result).toEqual(result)
    expect(await h.repos.pendingInputs(tx, 'task-1')).toMatchObject([
      { request_id: 'rework', text: expect.stringMatching(/run-1.*Missing evidence/) },
    ])
  })
  expect(h.resources.restoreScript.calls).toHaveLength(0)
})
it('cancelled intent still permits resolution of unknown executions', async () => {
  await seed({ status: 'in_progress', control_intent: 'cancel', dispatch_epoch: 1 })
  await h.repos.withTx((tx) => h.repos.insertRun(tx, runFixture({ status: 'unknown' })))
  const detail = await h.service.get(principal, 'task-1')
  expect(detail.allowed_commands).toContain('resolve_execution')
  expect(detail.allowed_commands).not.toContain('resume')
})
