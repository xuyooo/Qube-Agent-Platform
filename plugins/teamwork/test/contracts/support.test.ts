import { expect, it, vi } from 'vitest'
import {
  type AfsOperation,
  ApiErrorSchema,
  BoardSnapshotSchema,
  TaskDetailSchema,
} from '../../contracts/index.js'
import { FakeAfs } from '../fakes/afs.js'
import { FakeClock } from '../fakes/clock.js'
import {
  FakeContextBuilder,
  FakeLifecycleGuard,
  FakeReconciler,
  FakeResourceManager,
  FakeRunLifecycle,
  FakeStateMachine,
} from '../fakes/collaborators.js'
import { FakeError } from '../fakes/control.js'
import { FakeMcpScopeRegistry, FakePluginGuardRegistry } from '../fakes/registries.js'
import { FakeQueue, InMemoryRepos } from '../fakes/repos.js'
import { createApiMock, sevenStateClient } from '../mocks/api.js'
import { detailFixture, epoch, runFixture, taskFixture } from '../mocks/fixtures.js'

const operation: AfsOperation = {
  owner_id: 'owner-1',
  op_attempt: 1,
  task_id: 'task-1',
  resource_id: 'resource-1',
  workspace_id: 'workspace-1',
  external_id: 'external-1',
  op_id: 'mount-old',
  operation: 'mount',
  path: '/output',
}
it('API adapter covers create, inputs, respond, all pages and script failures', async () => {
  const client = await sevenStateClient()
  const api = createApiMock(client)
  const post = (path: string, body: object) =>
    api(
      new Request(`http://fake/api/teamwork${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    )
  client.createScript.returns(detailFixture())
  expect(
    (
      await post('', {
        request_id: 'create',
        title: 'Task',
        brief: '',
        acceptance: ['Evidence'],
        coordinator_id: 'workspace-1',
      })
    ).status,
  ).toBe(201)
  expect(client.createScript.calls[0][0].priority).toBe('normal')
  const response = {
    task_id: 'task-backlog',
    request_id: 'input',
    status: 'accepted' as const,
    version: 1,
  }
  client.inputsScript.returns(response)
  expect(
    (
      await post('/task-backlog/inputs', {
        request_id: 'input',
        expected_version: 0,
        text: 'Continue',
      })
    ).status,
  ).toBe(202)
  client.respondScript.returns({ ...response, request_id: 'answer', status: 'applied' })
  expect(
    (
      await post('/task-backlog/requests/question/respond', {
        request_id: 'answer',
        expected_version: 0,
        run_id: 'run-1',
        session_id: 'session-1',
        answers: { choice: 'yes' },
      })
    ).status,
  ).toBe(200)
  expect(client.respondScript.calls[0][1]).toBe('question')
  for (const route of ['work-items', 'runs', 'sessions', 'artifacts', 'events'])
    expect(
      (await api(new Request(`http://fake/api/teamwork/task-backlog/${route}?limit=1`))).status,
    ).toBe(200)
  expect((await api(new Request('http://fake/api/teamwork/capabilities'))).status).toBe(200)
  expect(
    (await api(new Request('http://fake/api/teamwork/task-backlog/runs?limit=0'))).status,
  ).toBe(400)
  expect((await api(new Request('http://fake/api/teamwork-other'))).status).toBe(404)
  await expect(
    post('/task-backlog/inputs', {
      request_id: 'unscripted',
      expected_version: 1,
      text: 'Fail loudly',
    }),
  ).rejects.toThrow('Unscripted')
})
it('late mount remains possible after current read-only observation', async () => {
  const afs = new FakeAfs()
  const gate = afs.hold('mount-old')
  const pending = afs.execute(operation)
  await afs.execute({ ...operation, op_id: 'seal', operation: 'seal' })
  expect((await afs.probe(operation)).mode).toBe('read_only')
  gate.resolve()
  await pending
  expect((await afs.probe(operation)).mode).toBe('read_write')
})
it('explicit operation invalidation prevents late mount; permission revocation is visible', async () => {
  const afs = new FakeAfs()
  const gate = afs.hold('mount-old')
  const pending = afs.execute(operation)
  afs.invalidateOperation(operation)
  gate.resolve()
  expect(await pending).toMatchObject({ outcome: 'rejected', definitely_not_applied: true })
  afs.revokePermission('resource-1')
  expect((await afs.probe(operation)).mode).toBe('unknown')
  expect((await afs.execute({ ...operation, op_id: 'new' })).outcome).toBe('rejected')
  afs.restorePermission('resource-1')
  expect((await afs.execute({ ...operation, op_id: 'new' })).outcome).toBe('confirmed')
})
it('AFS scripts inject uncertainty, probe failures, digest drift and slow calls', async () => {
  const clock = new FakeClock()
  const afs = new FakeAfs(clock)
  afs.executeScript.returns({ outcome: 'uncertain', error: 'ACK lost' })
  expect((await afs.execute(operation)).outcome).toBe('uncertain')
  afs.probeScript.fails(new Error('offline'))
  await expect(afs.probe(operation)).rejects.toThrow('offline')
  afs.setObservation(operation, {
    external_id: 'external-1',
    mode: 'read_only',
    observed_at: epoch,
    digest: 'changed',
  })
  const gate = afs.hold('slow')
  const pending = afs.execute({ ...operation, op_id: 'slow', operation: 'seal' })
  clock.advance(60_000)
  expect(clock.now().toISOString()).toBe('2026-01-01T00:01:00.000Z')
  gate.resolve()
  await pending
  expect(await afs.probe(operation)).toMatchObject({
    mode: 'read_only',
    digest: 'changed',
    observed_at: clock.now().toISOString(),
  })
})
it('clock is isolated and delayed queue jobs become due without sleeps', async () => {
  const clock = new FakeClock()
  const date = clock.now()
  date.setTime(0)
  expect(clock.now().toISOString()).toBe(epoch)
  const repos = new InMemoryRepos(clock)
  const queue = new FakeQueue(repos)
  await repos.withTx((tx) =>
    queue.enqueue(tx, {
      task_id: 'task-1',
      owner_id: 'owner-1',
      reason: 'sweep',
      dedupe_key: 'retry',
      not_before: '2026-01-01T00:00:10.000Z',
    }),
  )
  expect(queue.due()).toHaveLength(0)
  clock.advance(10_000)
  expect(queue.due()).toHaveLength(1)
  expect(() => clock.advance(-1)).toThrow()
})
it('plugin guard registry rejects duplicates and preserves thrown checks', async () => {
  const registry = new FakePluginGuardRegistry()
  const guard = {
    mutate: vi.fn(async () => {
      throw new Error('unavailable')
    }),
  }
  registry.register('teamwork', guard)
  expect(registry.get('teamwork')).toBe(guard)
  expect(() => registry.register('teamwork', guard)).toThrow('Duplicate')
  await expect(
    registry.get('teamwork')?.mutate(
      {
        principal: { id: 'admin', role: 'admin' },
        plugin_id: 'teamwork',
        operation: 'disable',
      },
      async () => true,
    ),
  ).rejects.toThrow('unavailable')
  registry.unregister('teamwork')
  expect(registry.get('teamwork')).toBeNull()
})
it('MCP registry rejects ambiguous matches and resolver failures', async () => {
  const registry = new FakeMcpScopeRegistry<object>()
  const context = {
    principal: { id: 'owner-1', role: 'user' as const },
    workspace_id: 'workspace-1',
    session_id: 'session-1',
    ownership: {
      turn_owner: 'orchestrator' as const,
      owner: { owner_ref: 'task-1', owner_id: 'owner-1' },
    },
    execution_id: 'exec-1',
  }
  expect(await registry.resolve(context)).toBeNull()
  const scope = { name: 'teamwork', matches: async () => true, registerTools: async () => {} }
  registry.register(scope)
  expect(await registry.resolve(context)).toBe(scope)
  expect(() => registry.register(scope)).toThrow('Duplicate')
  registry.register({ ...scope, name: 'ambiguous' })
  await expect(registry.resolve(context)).rejects.toThrow('Multiple')
  registry.unregister('ambiguous')
  registry.register({
    ...scope,
    name: 'failure',
    matches: async () => {
      throw new Error('permission query failed')
    },
  })
  await expect(registry.resolve(context)).rejects.toThrow('permission query failed')
})
it('all collaborator ports expose recorded scripts without hidden success defaults', async () => {
  const context = new FakeContextBuilder()
  await expect(
    context.build({
      run_ref: { task_id: 'task-1', run_id: 'run-1', session_id: 'session-1', dispatch_epoch: 0 },
      actor: { id: 'owner-1', kind: 'owner' },
    }),
  ).rejects.toThrow('Unscripted')
  const resources = new FakeResourceManager()
  resources.prepareScript.returns({ state: 'uncertain', resources: [], evidence: null })
  expect((await resources.prepare('task-1')).state).toBe('uncertain')
  const gate = resources.releaseScript.hold()
  const release = resources.release('task-1')
  expect(resources.releaseScript.calls).toEqual([['task-1']])
  gate.resolve({ state: 'ready', resources: [], evidence: null })
  await release
  const runs = new FakeRunLifecycle()
  runs.dispatchScript.fails(new Error('dispatch failure'))
  await expect(runs.dispatch('run-1')).rejects.toThrow('dispatch failure')
  const repos = new InMemoryRepos()
  const guard = new FakeLifecycleGuard()
  guard.canStartScript.returns({ allowed: false, reason: 'unauthorized' })
  await repos.withTx(async (tx) => {
    expect((await guard.canStart(tx, { id: 'owner-1', kind: 'owner' })).allowed).toBe(false)
    runs.claimScript.returns(true)
    expect(await runs.claim(tx, runFixture())).toBe(true)
    const machine = new FakeStateMachine()
    machine.applyScript.returns({
      request_id: 'start',
      status: 'accepted',
      task_id: 'task-1',
      version: 1,
    })
    expect(
      (
        await machine.apply(
          tx,
          taskFixture(),
          { command: 'start', request_id: 'start', expected_version: 0 },
          { id: 'owner-1', kind: 'owner' },
        )
      ).status,
    ).toBe('accepted')
  })
  const reconcile = new FakeReconciler()
  reconcile.reconcileScript.returns({ task_id: 'task-1', state: 'idle', next_run_at: null })
  expect(
    (
      await reconcile.reconcile({
        task_id: 'task-1',
        owner_id: 'owner-1',
        reason: 'sweep',
        dedupe_key: 'sweep',
        not_before: null,
      })
    ).state,
  ).toBe('idle')
})
it('UI mock covers seven states, unknown, review, pagination and permission-before-write', async () => {
  const client = await sevenStateClient()
  const api = createApiMock(client)
  const board = BoardSnapshotSchema.parse(
    await (await api(new Request('http://fake/api/teamwork'))).json(),
  )
  expect(Object.values(board.columns).map((c) => c.total)).toEqual([1, 1, 1, 1, 1, 1, 1])
  expect(board.columns.blocked.items[0].badges).toContain('unknown')
  const detail = TaskDetailSchema.parse(
    await (await api(new Request('http://fake/api/teamwork/task-in_review'))).json(),
  )
  expect(detail.current_submission?.digest).toBe('fixture-digest')
  expect(detail.allowed_commands).toContain('accept')
  client.commandsScript.fails(new FakeError(409, 'version_conflict'))
  const command = () =>
    new Request('http://fake/api/teamwork/task-backlog/commands', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ command: 'start', request_id: 'r1', expected_version: 99 }),
    })
  const conflict = await api(command())
  expect(conflict.status).toBe(409)
  ApiErrorSchema.parse(await conflict.json())
  client.revokePermission()
  expect((await api(command())).status).toBe(404)
  expect(client.commandsScript.calls).toHaveLength(1)
})
it('subscriptions clean up and disconnect requires a fresh snapshot', async () => {
  const client = await sevenStateClient()
  const api = createApiMock(client)
  const response = await api(new Request('http://fake/api/teamwork/events'))
  const reader = response.body?.getReader()
  if (!reader) throw new Error('missing SSE')
  client.emit({ id: '1', task_id: 'task-backlog', version: 1, serverTime: epoch })
  expect(new TextDecoder().decode((await reader.read()).value)).toContain('event: invalidate')
  client.setConnection('disconnected')
  expect((await reader.read()).done).toBe(true)
  expect(client.subscriberCount).toBe(0)
  client.setConnection('connected')
  expect((await client.list({})).metrics.tasks).toBe(7)
  const newResponse = await api(new Request('http://fake/api/teamwork/events'))
  await newResponse.body?.cancel()
  expect(client.subscriberCount).toBe(0)
})
