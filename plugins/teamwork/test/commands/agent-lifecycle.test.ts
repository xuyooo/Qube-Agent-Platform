import { createHash } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as C from '../../contracts/index.js'
import { createResourceManager } from '../../server/resources/index.js'
import { scope } from '../../server/resources/storage.js'
import { createRunLifecycle } from '../../server/run-lifecycle/index.js'
import { FakeAfs } from '../fakes/afs.js'
import { deferred } from '../fakes/control.js'
import { runFixture, taskFixture } from '../mocks/fixtures.js'
import { agentContext, agentInput } from './agent.contract.js'
import { setup } from './support.js'

describe('T1 agent submission with real T2 lifecycle', () => {
  afterEach(() => vi.restoreAllMocks())
  it.each(['normal', 'delayed', 'lost'] as const)(
    'registers, reports, submits and verifies with real T3: %s ACK',
    async (ack) => {
      const h = setup()
      const afs = new FakeAfs(h.clock)
      const resources = createResourceManager({ ...h, afs, ownerId: 'owner-1' })
      // Read admission, recheck before recording prepare, then authorize send.
      for (let i = 0; i < 3; i++) h.lifecycle.canContinueScript.returns({ allowed: true })
      const lifecycle = createRunLifecycle({
        ...h,
        ownerId: 'owner-1',
        buildInput: async () => ({ expected_runtime_instance_id: 'runtime-1', prompt: 'Work' }),
      })
      await h.repos.withTx((tx) =>
        h.repos.insertTask(
          tx,
          taskFixture({
            status: 'ready',
            workflow_snapshot: {
              template_id: 't',
              version: '1',
              digest: 'template-digest',
              coordinator_prompt: 'Plan',
              member_prompt: 'Execute',
              max_parallel_members: 1,
            },
          }),
        ),
      )
      await resources.prepare('task-1')
      await h.repos.withTx((tx) => lifecycle.claim(tx, runFixture()))
      const running = deferred<void>()
      const release = deferred<void>()
      const dispatch = h.execution.dispatch.bind(h.execution)
      const send = vi.spyOn(h.execution, 'dispatch').mockImplementation(async (input) => {
        const fact = await dispatch(input)
        await h.repos.withTx((tx) => lifecycle.project(tx, 'run-1', fact))
        running.resolve()
        if (ack !== 'normal') await release.promise
        if (ack === 'lost') throw new Error('ACK lost')
        return fact
      })
      const pending = lifecycle.dispatch('run-1').then(
        () => null,
        (error: Error) => error,
      )
      await Promise.race([
        running.promise,
        pending.then((error) => {
          if (error) throw error
          if (!send.mock.calls.length) throw new Error('Run finished before dispatch')
        }),
      ])
      if (ack === 'normal') expect(await pending).toBeNull()
      const version = async () =>
        (await h.repos.withTx((tx) => h.repos.getTask(tx, 'task-1', 'owner-1', false)))!.version
      const digest = (text: string) => `sha256:${createHash('sha256').update(text).digest('hex')}`
      const { artifact } = await h.machine.agentCommands.registerArtifact(agentContext, {
        request_id: 'register',
        expected_version: await version(),
        run_ref: agentInput.run_ref,
        relative_path: 'result.txt',
        checksum: digest('result'),
        size_bytes: 6,
        media_type: 'text/plain',
      })
      afs.setFile(artifact.path, 'result')
      const operation = await h.repos.withTx(async (tx) => {
        const resource = (await h.repos.resources(tx, 'task-1'))[0]
        return C.AfsOperationSchema.parse(
          (await h.repos.getCommand(tx, scope(resource.id), `operation:${resource.op_id}`))
            ?.response,
        )
      })
      const result = { ...agentInput.result, artifact_ids: [artifact.id] }
      result.digest = digest(
        C.afsArtifactManifest({ operation, submission: result, artifacts: [artifact] }),
      )
      await h.machine.agentCommands.report(agentContext, {
        ...agentInput,
        result,
        expected_version: await version(),
      })
      const input = {
        ...agentInput,
        request_id: 'submit',
        result,
        expected_version: await version(),
      }
      await h.machine.agentCommands.submitReview(agentContext, input)
      // Repeat while the original ACK is still pending: observe only, never resend.
      await lifecycle.dispatch('run-1')
      release.resolve()
      const error = await pending
      if (ack === 'lost') expect(error?.message).toBe('ACK lost')
      else expect(error).toBeNull()
      await lifecycle.dispatch('run-1')
      expect(send).toHaveBeenCalledTimes(1)
      expect(h.execution.interruptScript.calls).toHaveLength(0)
      const fact = h.execution.emit('execution-1', { status: 'succeeded' })
      await h.repos.withTx(async (tx) => {
        await lifecycle.project(tx, 'run-1', fact)
        await lifecycle.applyOutcome(tx, 'run-1')
      })
      await expect(h.machine.agentCommands.submitReview(agentContext, input)).rejects.toMatchObject(
        {
          body: { code: 'invalid_transition' },
        },
      )
      const execute = afs.execute.bind(afs)
      vi.spyOn(afs, 'execute').mockImplementation(async (op) => {
        const outcome = await execute(op)
        if (op.operation === 'seal')
          afs.certifyArtifacts(
            C.AfsArtifactVerificationInputSchema.parse({
              operation: op,
              submission: result,
              artifacts: [artifact],
            }),
          )
        return outcome
      })
      const review = {
        task_id: 'task-1',
        submission: result,
        actor: { id: 'owner-1', kind: 'owner' as const },
      }
      expect((await resources.seal(review)).state).toBe('ready')
      expect((await resources.verify(review)).state).toBe('ready')
      afs.setFile(artifact.path, 'edited')
      expect((await resources.verify(review)).state).toBe('blocked')
    },
  )
  it.each(['success', 'exception', 'pause', 'cancel', 'cancel_exception'] as const)(
    'preserves submission or targets later control during %s ACK',
    async (mode) => {
      const h = setup()
      // Read admission, recheck before recording prepare, then authorize send.
      for (let i = 0; i < 3; i++) h.lifecycle.canContinueScript.returns({ allowed: true })
      const lifecycle = createRunLifecycle({
        ...h,
        ownerId: 'owner-1',
        buildInput: async () => ({ expected_runtime_instance_id: 'runtime-1', prompt: 'Work' }),
      })
      await h.repos.withTx(async (tx) => {
        await h.repos.insertTask(
          tx,
          taskFixture({
            status: 'ready',
            workflow_snapshot: {
              template_id: 't',
              version: '1',
              digest: 'template-digest',
              coordinator_prompt: 'Plan',
              member_prompt: 'Execute',
              max_parallel_members: 1,
            },
          }),
        )
        expect(await lifecycle.claim(tx, runFixture())).toBe(true)
      })
      const dispatch = h.execution.dispatch.bind(h.execution)
      vi.spyOn(h.execution, 'dispatch').mockImplementation(async (input) => {
        const fact = await dispatch(input)
        // Core facts may arrive before the dispatch request returns.
        await h.repos.withTx((tx) => lifecycle.project(tx, 'run-1', fact))
        const task = await h.repos.withTx((tx) => h.repos.getTask(tx, 'task-1', 'owner-1', false))
        // T1 permits pause before submission; cancel can supersede submission.
        if (mode !== 'pause')
          await h.machine.agentCommands.submitReview(agentContext, {
            ...agentInput,
            expected_version: task!.version,
          })
        if (mode === 'pause' || mode === 'cancel' || mode === 'cancel_exception') {
          const current = await h.repos.withTx((tx) =>
            h.repos.getTask(tx, 'task-1', 'owner-1', false),
          )
          await h.service.commands(
            { actor: { kind: 'owner', id: 'owner-1' }, ownerId: 'owner-1' },
            'task-1',
            {
              command: mode === 'pause' ? 'pause' : 'cancel',
              request_id: mode,
              expected_version: current!.version,
            },
          )
        }
        if (mode === 'exception' || mode === 'cancel_exception') throw new Error('ACK lost')
        return fact
      })
      if (mode === 'exception' || mode === 'cancel_exception')
        await expect(lifecycle.dispatch('run-1')).rejects.toThrow('ACK lost')
      else await lifecycle.dispatch('run-1')
      await lifecycle.dispatch('run-1')
      const controlled = mode === 'pause' || mode === 'cancel' || mode === 'cancel_exception'
      expect(h.execution.interruptScript.calls).toHaveLength(controlled ? 1 : 0)
      await h.repos.withTx(async (tx) => {
        expect((await h.repos.getRun(tx, 'run-1'))?.status).toBe(
          controlled ? 'interrupted' : 'running',
        )
        expect((await h.repos.getTask(tx, 'task-1', 'owner-1', false))?.control_intent).toBe(
          controlled ? (mode === 'pause' ? 'pause' : 'cancel') : 'submit_review',
        )
      })
      expect(h.execution.dispatchScript.calls).toHaveLength(1)
    },
  )
})
