import { describe, expect, it } from 'vitest'
import { ReportInputSchema, SubmitReviewInputSchema } from '../../contracts/index.js'
import { agentContext } from '../commands/agent.contract.js'
import { principal, setup } from '../commands/support.js'
import { epoch, runFixture, taskFixture } from '../mocks/fixtures.js'

// Regression for the repaired T1 seam; this does not implement T4 tools.
// Keep the owner-only HTTP boundary; do not fix this by impersonating an owner.
const agent = { id: 'session-1', kind: 'agent' as const }
const submission = {
  run_id: 'run-1',
  summary: 'Delivered',
  artifact_ids: [],
  criteria_evidence: [{ criterion: 'Deliver evidence', evidence: 'Checked' }],
  digest: `sha256:${'0'.repeat(64)}`,
  submitted_at: epoch,
}
const command = {
  command: 'submit_review' as const,
  request_id: 'review-1',
  expected_version: 0,
  submission,
}
const toolInput = {
  run_ref: { task_id: 'task-1', run_id: 'run-1', session_id: 'session-1', dispatch_epoch: 0 },
  request_id: command.request_id,
  expected_version: 0,
  result: submission,
}
async function seeded() {
  const h = setup()
  await h.repos.withTx(async (tx) => {
    await h.repos.insertTask(tx, taskFixture({ status: 'in_progress' }))
    await h.repos.insertRun(
      tx,
      runFixture({ status: 'running', session_id: 'session-1', execution_id: 'execution-1' }),
    )
    await h.repos.bindSession(tx, {
      session_id: 'session-1',
      task_id: 'task-1',
      work_item_id: null,
      workspace_id: 'workspace-1',
      role: 'coordinator',
      current_run_id: 'run-1',
      created_at: epoch,
    })
  })
  return h
}

describe('T4 integration regression at the T1 submission boundary', () => {
  it('accepts the Host-authenticated agent through the dedicated transaction entry', async () => {
    const h = await seeded()
    await expect(
      h.machine.agentCommands.submitReview(agentContext, toolInput),
    ).resolves.toMatchObject({ status: 'accepted', version: 1 })
  })
  it('owner command succeeds for the same valid persisted run and binding', async () => {
    const h = await seeded()
    await expect(h.service.commands(principal, 'task-1', command)).resolves.toMatchObject({
      status: 'accepted',
      version: 1,
    })
    await h.repos.withTx(async (tx) => {
      expect((await h.repos.getRun(tx, 'run-1'))?.result).toEqual(submission)
      expect((await h.repos.getTask(tx, 'task-1', 'owner-1', false))?.control_intent).toBe(
        'submit_review',
      )
    })
  })

  it('the command service rejects the real agent actor before command replay or writes', async () => {
    const h = await seeded()
    await expect(
      h.service.commands({ ownerId: 'owner-1', actor: agent }, 'task-1', command),
    ).rejects.toMatchObject({ body: { code: 'not_found' } })
    await h.repos.withTx(async (tx) => {
      expect(await h.repos.getCommand(tx, 'task:task-1', 'review-1')).toBeNull()
      expect((await h.repos.getRun(tx, 'run-1'))?.result).toBeNull()
    })
  })

  it('calling the reusable state machine under a locked authorized Task still rejects agent', async () => {
    const h = await seeded()
    await expect(
      h.repos.withTx(async (tx) => {
        const task = (await h.repos.getTask(tx, 'task-1', 'owner-1', true))!
        const binding = await h.repos.getSession(tx, 'session-1')
        expect(binding?.current_run_id).toBe('run-1')
        return h.machine.apply(tx, task, command, agent)
      }),
    ).rejects.toMatchObject({ body: { code: 'not_found' } })
    await h.repos.withTx(async (tx) => {
      expect((await h.repos.getTask(tx, 'task-1', 'owner-1', false))?.version).toBe(0)
      expect((await h.repos.getRun(tx, 'run-1'))?.result).toBeNull()
    })
  })

  it('frozen tool inputs carry artifact IDs, not an artifact registration payload', async () => {
    expect(ReportInputSchema.safeParse(toolInput).success).toBe(true)
    expect(SubmitReviewInputSchema.safeParse(toolInput).success).toBe(true)
    expect(ReportInputSchema.safeParse({ ...toolInput, artifacts: [] }).success).toBe(false)
    const h = await seeded()
    await expect(
      h.service.commands(principal, 'task-1', {
        ...command,
        submission: { ...submission, artifact_ids: ['unregistered-file'] },
      }),
    ).rejects.toMatchObject({ body: { code: 'invalid_transition' } })
  })
})
