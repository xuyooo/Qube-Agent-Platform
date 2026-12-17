import { createHash } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import * as C from '../../contracts/index.js'
import { createCapabilities } from '../../server/capabilities.js'
import { createDeliveries } from '../../server/deliveries.js'
import { createLifecycleGuard } from '../../server/lifecycle.js'
import { createPluginCommands } from '../../server/plugin-commands.js'
import { createPluginGuard } from '../../server/plugin-guard.js'
import { createMemberReconciler } from '../../server/reconcile/members.js'
import { createWorkspaceResources } from '../../server/resources/member.js'
import { resourceRunPath } from '../../server/resources/storage.js'
import { FakeAfs } from '../fakes/afs.js'
import { epoch, runFixture, taskFixture, workItemFixture } from '../mocks/fixtures.js'
import { agentContext } from './agent.contract.js'
import { principal, setup } from './support.js'

const admin = { ownerId: 'admin', actor: { id: 'admin', kind: 'admin' as const } }
it('allows an authenticated publisher to upload only and exposes the activation version to admins only', async () => {
  const h = setup()
  const isAdministrator = async (a: C.Actor) => a.id === 'admin'
  const lifecycle = createLifecycleGuard({ ...h, isAdministrator })
  const deps = { ...h, lifecycle, isAdministrator }
  const guard = createPluginGuard(deps)
  const mutate = vi.fn(async () => true)
  const service = { id: 'plugin-admin', role: 'service' as const }
  const user = { id: 'admin', role: 'admin' as const }
  const change = (
    operation: 'upsert' | 'disable' | 'enable' | 'uninstall',
    actor: typeof service | typeof user,
  ) => guard.mutate({ operation, principal: actor, plugin_id: 'teamwork' }, mutate)
  expect((await change('upsert', service)).allowed).toBe(true)
  for (const operation of ['disable', 'enable', 'uninstall'] as const)
    expect((await change(operation, service)).allowed).toBe(false)
  expect(mutate).toHaveBeenCalledTimes(1)
  expect((await change('disable', user)).allowed).toBe(true)
  expect((await change('enable', user)).allowed).toBe(true)
  const caps = createCapabilities({
    ...h,
    runtimeStatus: async () => ({ workerReady: true, runtimes: [] }),
  })
  expect(await caps(principal)).not.toHaveProperty('settings_version')
  const state = await caps(admin)
  expect(state.lifecycle).toBe('disabled')
  const command = createPluginCommands(deps)
  const input = {
    command: 'enable' as const,
    request_id: 'enable-now',
    expected_version: state.settings_version!,
  }
  await expect(command.execute(principal, input)).rejects.toMatchObject({ body: { status: 404 } })
  expect((await command.execute(admin, input)).lifecycle).toBe('active')
  expect(await h.repos.withTx((tx) => lifecycle.canStart(tx, principal.actor))).toEqual({
    allowed: true,
  })
})

const task = taskFixture({
  status: 'in_progress',
  started_at: epoch,
  workflow_snapshot: {
    template_id: 'test',
    version: '1',
    digest: 'test',
    coordinator_prompt: 'plan',
    member_prompt: 'execute',
    max_parallel_members: 3,
  },
})
async function frozenPlan() {
  const h = setup()
  const { repos, clock } = h
  const afs = new FakeAfs(clock)
  const lifecycle = createLifecycleGuard({ repos, isAdministrator: async () => false })
  const deps = { ...h, afs, lifecycle, ownerId: principal.ownerId }
  await repos.withTx(async (tx) => {
    await repos.insertTask(tx, task)
    await repos.insertWorkItem(tx, workItemFixture())
    await repos.insertRun(
      tx,
      runFixture({
        status: 'succeeded',
        started_at: epoch,
        ended_at: epoch,
        outcome_applied_at: epoch,
      }),
    )
    await repos.claimCommand(tx, {
      scope_key: 'teamwork:plan:task-1',
      request_id: 'frozen',
      payload_hash: 'frozen',
      actor: { kind: 'agent', id: 'c' },
      status: 'accepted',
      response: {},
      created_at: epoch,
      completed_at: epoch,
    })
  })
  const resourcesFor = createWorkspaceResources(deps)
  const authorized = vi.fn(async () => true)
  const runs = { ...h.runs, claim: vi.fn(async (tx: C.Tx, run: C.Run) => repos.insertRun(tx, run)) }
  const advance = createMemberReconciler({
    ...deps,
    resourcesFor,
    runs,
    authorizeAssignees: authorized,
  })
  return { ...deps, advance, resourcesFor, authorized, runs }
}
it('shows a stopped required member once, resumes after recovery, and never dispatches while unavailable', async () => {
  const h = await frozenPlan()
  h.authorized.mockResolvedValue(false)
  await h.advance(task.id)
  const first = (await h.service.get(principal, task.id)).task
  expect(first).toMatchObject({ status: 'blocked', blocked_reason: { code: 'member_unavailable' } })
  await h.advance(task.id)
  expect((await h.service.get(principal, task.id)).task.version).toBe(first.version)
  expect(h.runs.claim).not.toHaveBeenCalled()
  h.authorized.mockResolvedValue(true)
  await h.advance(task.id)
  expect((await h.service.get(principal, task.id)).task).toMatchObject({
    status: 'in_progress',
    blocked_reason: null,
  })
  expect(h.runs.claim).toHaveBeenCalledTimes(1)
})
const digest = (s: string) => `sha256:${createHash('sha256').update(s).digest('hex')}`
it('freezes a member CSV before summary, permits the current coordinator and owner, rejects stale or unrelated reads', async () => {
  const { repos, afs, resourcesFor, advance } = await frozenPlan()
  const manager = resourcesFor('member-1')
  const mount = (await manager.prepare(task.id)).resources[0]
  const operation = await repos.withTx(async (tx) =>
    C.AfsOperationSchema.parse(
      (await repos.getCommand(tx, `teamwork:resource:${mount.id}`, `operation:${mount.op_id}`))
        ?.response,
    ),
  )
  const artifact = {
    id: 'csv',
    task_id: task.id,
    work_item_id: 'item-1',
    run_id: 'member-run',
    path: `${resourceRunPath(operation.path, 'member-run')}/result.csv`,
    checksum: digest('abc'),
    size_bytes: 3,
    media_type: 'text/csv',
    created_at: epoch,
  }
  const result = {
    run_id: 'member-run',
    summary: 'done',
    artifact_ids: ['csv'],
    submitted_at: epoch,
    criteria_evidence: [{ criterion: 'Evidence', evidence: 'csv' }],
    digest: '',
  }
  result.digest = digest(
    C.afsArtifactManifest({ operation, submission: result, artifacts: [artifact] }),
  )
  await repos.withTx(async (tx) => {
    await repos.insertRun(
      tx,
      runFixture({
        id: 'member-run',
        kind: 'member',
        work_item_id: 'item-1',
        dispatch_key: 'd2',
        status: 'succeeded',
        outcome_applied_at: epoch,
        result,
      }),
    )
    await repos.saveWorkItem(
      tx,
      workItemFixture({
        status: 'submitted',
        result_run_id: 'member-run',
        submission: result,
        version: 1,
      }),
      0,
    )
    await repos.insertArtifact(tx, artifact)
  })
  afs.setFile(artifact.path, 'abc')
  const apply = afs.execute.bind(afs)
  vi.spyOn(afs, 'execute').mockImplementation(async (op) => {
    const response = await apply(op)
    if (op.operation === 'seal')
      afs.certifyArtifacts(
        C.AfsArtifactVerificationInputSchema.parse({
          operation: op,
          submission: result,
          artifacts: [artifact],
        }),
      )
    return response
  })
  const readArtifact = vi.fn(
    async (
      _input: C.AfsArtifactVerificationInput,
      snapshot: string,
      _id: string,
      offset: number,
    ) => {
      expect(snapshot).toBe('snapshot-1')
      return Buffer.from('abc').subarray(offset)
    },
  )
  const deliveries = createDeliveries(repos, Object.assign(afs, { readArtifact }))
  await expect(deliveries.download(principal, task.id, 'csv')).rejects.toMatchObject({
    body: { status: 404 },
  })
  await advance(task.id)
  const summary = await repos.withTx(async (tx) => {
    const queued = (await repos.activeRuns(tx, task.id))[0]
    expect(queued.kind).toBe('coordinator')
    await repos.saveRun(
      tx,
      { ...queued, status: 'running', execution_id: 'execution-1', session_id: 'session-1' },
      queued.applied_exec_seq,
    )
    await repos.bindSession(tx, {
      session_id: 'session-1',
      task_id: task.id,
      work_item_id: null,
      workspace_id: 'workspace-1',
      role: 'coordinator',
      current_run_id: queued.id,
      created_at: epoch,
    })
    return queued
  })
  const request = {
    run_ref: { task_id: task.id, run_id: summary.id, dispatch_epoch: 0, session_id: 'session-1' },
    artifact_id: 'csv',
  }
  expect((await deliveries.forAgent(agentContext, request)).data_base64).toBe('YWJj')
  await expect(
    deliveries.forAgent({ ...agentContext, execution_id: 'old' }, request),
  ).rejects.toMatchObject({ body: { status: 404 } })
  await expect(
    deliveries.download(
      { ownerId: 'other', actor: { kind: 'owner', id: 'other' } },
      task.id,
      'csv',
    ),
  ).rejects.toMatchObject({ body: { status: 404 } })
  expect(await (await deliveries.download(principal, task.id, 'csv')).text()).toBe('abc')
  await repos.withTx((tx) => repos.saveWorkItem(tx, workItemFixture({ version: 2 }), 1))
  await expect(deliveries.forAgent(agentContext, request)).rejects.toMatchObject({
    body: { status: 404 },
  })
  expect(readArtifact).toHaveBeenCalledTimes(2)
})
