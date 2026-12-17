import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ManagedExecution } from '../../../../internal/types/managed-execution.js'
import type { Run, Task } from '../../contracts/index.js'
import { FakeClock } from '../../test/fakes/clock.js'
import { FakeLifecycleGuard, FakeResourceManager } from '../../test/fakes/collaborators.js'
import { deferred } from '../../test/fakes/control.js'
import { FakeExecution } from '../../test/fakes/execution.js'
import { runFixture, taskFixture, workItemFixture } from '../../test/mocks/fixtures.js'
import type { QueuePort, Repos } from '../ports.js'
import { createStateMachine } from '../state-machine.js'
import { createRunLifecycle } from './index.js'

export const workflow = {
  template_id: 't',
  version: '1',
  digest: 'd',
  coordinator_prompt: 'Plan',
  member_prompt: 'Execute',
  max_parallel_members: 1,
}
export function lifecycleContract(
  name: string,
  setup: () => Promise<{ repos: Repos; queue: QueuePort }>,
) {
  describe(name, () => {
    let repos: Repos
    let queue: QueuePort
    let clock: FakeClock
    let execution: FakeExecution
    let guard: FakeLifecycleGuard
    let buildInput: ReturnType<
      typeof vi.fn<() => Promise<{ expected_runtime_instance_id: string; prompt: string }>>
    >
    let runs: ReturnType<typeof createRunLifecycle>
    const factory = (ownerId = 'owner-1') =>
      createRunLifecycle({ repos, queue, clock, execution, lifecycle: guard, ownerId, buildInput })
    const getRun = (id = 'run-1') => repos.withTx(async (tx) => (await repos.getRun(tx, id))!)
    const getTask = () =>
      repos.withTx(async (tx) => (await repos.getTask(tx, 'task-1', 'owner-1', false))!)
    async function change(patch: Partial<Task>) {
      await repos.withTx(async (tx) => {
        const task = (await repos.getTask(tx, 'task-1', 'owner-1', true))!
        expect(
          await repos.saveTask(tx, { ...task, ...patch, version: task.version + 1 }, task.version),
        ).toBe(true)
      })
    }
    async function claim(patch: Partial<Run> = {}) {
      return repos.withTx((tx) => runs.claim(tx, runFixture(patch)))
    }
    async function fact() {
      const run = await getRun()
      return (await execution.get({
        execution_id: run.execution_id!,
        owner: { owner_id: 'owner-1', owner_ref: 'task-1' },
      }))!
    }
    const project = (value: ManagedExecution) =>
      repos.withTx((tx) => runs.project(tx, 'run-1', value))
    const apply = () => repos.withTx((tx) => runs.applyOutcome(tx, 'run-1'))
    const finish = async (patch: Partial<ManagedExecution> = {}) => {
      const old = await fact()
      const value = execution.emit(old.id, { status: 'succeeded', ...patch })
      await project(value)
      return value
    }
    beforeEach(async () => {
      ;({ repos, queue } = await setup())
      clock = new FakeClock()
      execution = new FakeExecution(clock)
      guard = new FakeLifecycleGuard()
      for (let n = 0; n < 20; n++) guard.canContinueScript.returns({ allowed: true })
      buildInput = vi.fn(async () => ({
        expected_runtime_instance_id: 'runtime-1',
        prompt: 'Frozen prompt',
      }))
      runs = factory()
      await repos.withTx((tx) =>
        repos.insertTask(tx, taskFixture({ status: 'ready', workflow_snapshot: workflow })),
      )
    })
    it('ten competing claims have one durable winner including queued occupancy', async () => {
      const results = await Promise.all(
        Array.from({ length: 10 }, (_, i) => claim({ id: `r-${i}`, dispatch_key: `k-${i}` })),
      )
      expect(results.filter(Boolean)).toHaveLength(1)
      expect(await repos.withTx((tx) => repos.activeRuns(tx, 'task-1'))).toHaveLength(1)
    })
    it('claim and its event/queue roll back together', async () => {
      await expect(
        repos.withTx(async (tx) => {
          expect(await runs.claim(tx, runFixture())).toBe(true)
          throw new Error('rollback')
        }),
      ).rejects.toThrow('rollback')
      expect(await getRun()).toBeNull()
      expect(
        (await repos.withTx((tx) => repos.events(tx, 'task-1', { limit: 100 }))).items,
      ).toHaveLength(0)
      expect(await claim()).toBe(true)
    })
    it('rejects foreign owner and malformed/new-epoch claims', async () => {
      await expect(repos.withTx((tx) => factory('other').claim(tx, runFixture()))).rejects.toThrow(
        'Task not found',
      )
      expect(await claim({ dispatch_epoch: 1 })).toBe(false)
      expect(await claim({ status: 'running' })).toBe(false)
      expect(await claim({ kind: 'member' })).toBe(false)
    })
    it('prepare seq zero binds before dispatch and preserves omitted session in frozen input', async () => {
      await claim()
      execution.dispatchScript.next(async (input) => {
        const run = await getRun()
        expect(run.applied_exec_seq).toBe(0)
        expect(run.execution_id).toBe(input.execution_id)
        expect(run.session_id).toBeTruthy()
        expect(input.session_id).toBeUndefined()
        expect(input.owner).toEqual({ owner_id: 'owner-1', owner_ref: 'task-1' })
        expect(await repos.withTx((tx) => repos.getSession(tx, run.session_id!))).toMatchObject({
          current_run_id: run.id,
        })
      })
      await runs.dispatch('run-1')
      expect((await getRun()).status).toBe('running')
      expect(execution.acceptedCount).toBe(1)
    })
    it('prepare ACK loss survives factory restart and cancel using the durable original input', async () => {
      await claim()
      execution.loseNextPrepareAck = true
      await expect(runs.dispatch('run-1')).rejects.toMatchObject({ status: 503 })
      expect((await getRun()).execution_id).toBeNull()
      await change({ control_intent: 'cancel', dispatch_epoch: 1 })
      buildInput.mockRejectedValue(new Error('must not rebuild'))
      runs = factory()
      await runs.dispatch('run-1')
      expect((await getRun()).status).toBe('interrupted')
      expect(execution.acceptedCount).toBe(0)
      expect(buildInput).toHaveBeenCalledTimes(1)
    })
    it('prepare/cancel interleave never sends and external prepare holds no Task lock', async () => {
      await claim()
      execution.afterPrepare.next(async () =>
        change({ control_intent: 'cancel', dispatch_epoch: 1 }),
      )
      await runs.dispatch('run-1')
      expect(execution.acceptedCount).toBe(0)
      expect((await getRun()).outcome_applied_at).toBeTruthy()
      expect((await getTask()).control_intent).toBe('cancel')
      expect((await getTask()).status).not.toBe('cancelled')
    })
    it('binding rollback cannot dispatch; a restart recovers the prepared identity', async () => {
      await claim()
      const original = repos.bindSession.bind(repos)
      const spy = vi.spyOn(repos, 'bindSession').mockRejectedValueOnce(new Error('binding failure'))
      await expect(runs.dispatch('run-1')).rejects.toThrow('binding failure')
      expect(execution.acceptedCount).toBe(0)
      expect((await getRun()).execution_id).toBeNull()
      spy.mockImplementation(original)
      await factory().dispatch('run-1')
      expect(execution.prepareScript.calls).toHaveLength(2)
      expect(execution.acceptedCount).toBe(1)
    })
    it('dispatch ACK loss uses get and never re-dispatches after restart', async () => {
      await claim()
      execution.loseNextAck = true
      await expect(runs.dispatch('run-1')).rejects.toMatchObject({ status: 503 })
      expect((await getRun()).status).toBe('running')
      await factory().dispatch('run-1')
      expect(execution.dispatchScript.calls).toHaveLength(1)
      expect(execution.acceptedCount).toBe(1)
    })
    it('ambiguous failure before send and 404/null never permit replay or release the slot', async () => {
      await claim()
      execution.dispatchScript.fails(new Error('network lost'))
      vi.spyOn(execution, 'get').mockResolvedValue(null)
      await expect(runs.dispatch('run-1')).rejects.toThrow('network lost')
      clock.advance(1_000_000)
      await factory().dispatch('run-1')
      expect(execution.dispatchScript.calls).toHaveLength(1)
      expect((await getRun()).status).toBe('queued')
      expect(await claim({ id: 'new', dispatch_key: 'new' })).toBe(false)
    })
    it('cancel fences an in-flight delayed dispatch before it can be accepted', async () => {
      await claim()
      const entered = deferred<void>()
      const release = deferred<void>()
      execution.dispatchScript.next(async () => {
        entered.resolve()
        await release.promise
      })
      const pending = runs.dispatch('run-1')
      void pending.catch(() => {})
      await entered.promise
      await change({ control_intent: 'cancel', dispatch_epoch: 1 })
      await factory().interrupt('run-1', 'cancel-request')
      release.resolve()
      await expect(pending).rejects.toMatchObject({ status: 409 })
      expect(execution.acceptedCount).toBe(0)
      expect((await getRun()).status).toBe('interrupted')
    })
    it('dispatch winning a cancel race is interrupted at the same identity afterwards', async () => {
      await claim()
      execution.dispatchScript.next(async () =>
        change({ control_intent: 'pause', dispatch_epoch: 1 }),
      )
      await runs.dispatch('run-1')
      expect(execution.acceptedCount).toBe(1)
      expect((await getRun()).status).toBe('interrupted')
      expect(execution.interruptScript.calls[0][0].execution_id).toBe((await getRun()).execution_id)
    })
    it('delivered interrupt preserves unknown occupancy and does not finalize cancellation', async () => {
      await claim()
      await runs.dispatch('run-1')
      execution.interruptDeliveredOnly = true
      await change({ control_intent: 'cancel', dispatch_epoch: 1 })
      await runs.interrupt('run-1', 'stop')
      expect((await getRun()).status).toBe('unknown')
      expect((await getRun()).outcome_applied_at).toBeNull()
      expect((await getTask()).status).not.toBe('cancelled')
      expect(await claim({ id: 'next', dispatch_key: 'next', attempt: 2 })).toBe(false)
    })
    it('monotone sequence ignores stale/duplicate facts and absorbs terminal changes', async () => {
      await claim()
      await runs.dispatch('run-1')
      const running = await fact()
      const end = await finish()
      const before = await getRun()
      expect(await project(running)).toEqual(before)
      expect(await project(end)).toEqual(before)
      expect(await project({ ...end, status: 'failed', last_seq: 50 })).toEqual(before)
      expect(await apply()).toBe(true)
      expect(await apply()).toBe(false)
      expect((await getTask()).status).not.toBe('done')
    })
    it('mismatched owner, key, session, execution and runtime facts cannot project', async () => {
      await claim()
      await runs.dispatch('run-1')
      const old = await fact()
      for (const patch of [
        { id: 'wrong' },
        { dispatch_key: 'wrong' },
        { session_id: 'wrong' },
        { runtime_instance_id: 'wrong' },
        { owner: { owner_id: 'other', owner_ref: 'task-1' } },
      ]) {
        await expect(project({ ...old, ...patch, last_seq: 10 })).rejects.toThrow(
          'identity mismatch',
        )
      }
      expect((await getRun()).applied_exec_seq).toBe(1)
    })
    it('outcome failure rolls back Task changes, marker and event and can be retried exactly once', async () => {
      await claim()
      await runs.dispatch('run-1')
      await finish({ status: 'failed' })
      const before = await getTask()
      const original = queue.enqueue.bind(queue)
      const spy = vi.spyOn(queue, 'enqueue').mockRejectedValueOnce(new Error('queue failed'))
      await expect(apply()).rejects.toThrow('queue failed')
      expect(await getTask()).toEqual(before)
      expect((await getRun()).outcome_applied_at).toBeNull()
      spy.mockImplementation(original)
      expect(await apply()).toBe(true)
      expect(await apply()).toBe(false)
      expect((await getTask()).blocked_reason?.code).toBe('execution_failed')
      const events = await repos.withTx((tx) => repos.events(tx, 'task-1', { limit: 100 }))
      expect(events.items.filter((e) => e.payload.phase === 'outcome')).toHaveLength(1)
    })
    it('safe unsent failure schedules 10 seconds; T1 retry claims the new epoch before saving Task', async () => {
      await claim()
      await runs.dispatch('run-1')
      await finish({
        status: 'failed',
        send_state: 'not_sent',
        failure: { code: 'busy', message: 'Busy', retryable: true, definitely_not_sent: true },
      })
      await apply()
      expect((await getRun()).next_retry_at).toBe(
        new Date(clock.now().getTime() + 10_000).toISOString(),
      )
      const machine = createStateMachine({
        repos,
        queue,
        clock,
        lifecycle: guard,
        runs,
        resources: new FakeResourceManager(),
        workflow,
      })
      await repos.withTx(async (tx) => {
        await repos.getSettings(tx, true)
        const task = (await repos.getTask(tx, 'task-1', 'owner-1', true))!
        await machine.apply(
          tx,
          task,
          {
            command: 'retry',
            request_id: 'retry',
            expected_version: task.version,
            run_id: 'run-1',
          },
          { id: 'owner-1', kind: 'owner' },
        )
      })
      const active = await repos.withTx((tx) => repos.activeRuns(tx, 'task-1'))
      expect(active).toHaveLength(1)
      expect(active[0]).toMatchObject({ attempt: 2, dispatch_epoch: 1, status: 'queued' })
      expect(active[0].dispatch_key).not.toBe('dispatch-1')
    })
    it('retryable without not-sent proof never schedules automatic retry', async () => {
      await claim()
      await runs.dispatch('run-1')
      await finish({
        status: 'failed',
        failure: { code: 'lost', message: 'Lost', retryable: true, definitely_not_sent: false },
      })
      await apply()
      expect((await getRun()).failure?.safe_to_retry).toBe(false)
      expect((await getTask()).next_run_at).toBeNull()
    })
    it('submit_review intent, result and resource restoration boundary survive execution outcome', async () => {
      await claim()
      await runs.dispatch('run-1')
      await change({ control_intent: 'submit_review', dispatch_epoch: 1, result_run_id: 'run-1' })
      await finish()
      await apply()
      expect(await getTask()).toMatchObject({
        control_intent: 'submit_review',
        result_run_id: 'run-1',
      })
      expect((await getTask()).status).not.toBe('in_review')
    })
    it('waiting_resource is not cleared by outcome', async () => {
      await claim()
      await runs.dispatch('run-1')
      await change({
        status: 'blocked',
        blocked_reason: {
          code: 'waiting_resource',
          message: 'Restore',
          run_id: null,
          resource_id: null,
        },
      })
      await finish()
      await apply()
      expect((await getTask()).blocked_reason?.code).toBe('waiting_resource')
    })
    it('member success without structured report blocks the item instead of inventing acceptance', async () => {
      await repos.withTx((tx) => repos.insertWorkItem(tx, workItemFixture()))
      await claim({ kind: 'member', work_item_id: 'item-1' })
      await runs.dispatch('run-1')
      await finish()
      await apply()
      expect(await repos.withTx((tx) => repos.getWorkItem(tx, 'item-1'))).toMatchObject({
        status: 'blocked',
        result_run_id: null,
      })
    })
    it('resolve reentry after Core ACK loss keeps exact persisted request and applies outcome once', async () => {
      await claim()
      await runs.dispatch('run-1')
      await finish({ status: 'unknown' })
      const pending = {
        request_id: 'resolution',
        outcome: 'failed' as const,
        evidence: {
          description: 'Confirmed stopped',
          references: ['audit-1'],
          recorded_at: clock.now().toISOString(),
          actor: { id: 'owner-1', kind: 'owner' as const },
        },
      }
      const machine = createStateMachine({
        repos,
        queue,
        clock,
        lifecycle: guard,
        runs,
        resources: new FakeResourceManager(),
        workflow,
      })
      await repos.withTx(async (tx) => {
        const task = (await repos.getTask(tx, 'task-1', 'owner-1', true))!
        await machine.apply(
          tx,
          task,
          {
            command: 'resolve_execution',
            request_id: pending.request_id,
            expected_version: task.version,
            run_id: 'run-1',
            outcome: pending.outcome,
            evidence: pending.evidence,
          },
          { id: 'owner-1', kind: 'owner' },
        )
      })
      const realResolve = execution.resolve.bind(execution)
      const spy = vi.spyOn(execution, 'resolve').mockImplementationOnce(async (input) => {
        // A fresh transaction is possible: the T1 intent committed and no DB lock
        // is held across this external call.
        expect((await getRun()).pending_resolution).toEqual(pending)
        await realResolve(input)
        throw new Error('resolve ACK lost')
      })
      await expect(runs.resolve('run-1')).rejects.toThrow('resolve ACK lost')
      expect((await getRun()).pending_resolution).toEqual(pending)
      clock.advance(60_000)
      spy.mockImplementation(realResolve)
      await factory().resolve('run-1')
      await factory().resolve('run-1')
      expect(spy).toHaveBeenCalledTimes(2)
      expect(spy.mock.calls[1][0]).toEqual(spy.mock.calls[0][0])
      expect(await getRun()).toMatchObject({ status: 'failed', pending_resolution: null })
      expect((await getRun()).outcome_applied_at).toBeTruthy()
    })
    it('guard denial fences prepared execution without dispatch', async () => {
      await claim()
      const deny = new FakeLifecycleGuard()
      deny.canContinueScript.returns({ allowed: false, reason: 'disabled' })
      await createRunLifecycle({
        repos,
        execution,
        queue,
        clock,
        lifecycle: deny,
        ownerId: 'owner-1',
        buildInput,
      }).dispatch('run-1')
      expect(execution.acceptedCount).toBe(0)
      expect((await getRun()).status).toBe('interrupted')
    })
    it('concurrent dispatch workers commit a single send decision', async () => {
      await claim()
      await Promise.all([
        runs.dispatch('run-1'),
        factory().dispatch('run-1'),
        factory().dispatch('run-1'),
      ])
      expect(execution.dispatchScript.calls).toHaveLength(1)
      expect(execution.acceptedCount).toBe(1)
    })
    it('an epoch change alone prevents dispatch and fences the old prepared run', async () => {
      await claim()
      execution.afterPrepare.next(async () => change({ dispatch_epoch: 1 }))
      await runs.dispatch('run-1')
      expect(execution.acceptedCount).toBe(0)
      expect((await getRun()).status).toBe('interrupted')
    })
    it('old prepare seq zero cannot overwrite a later running binding', async () => {
      await claim()
      let initial: ManagedExecution | undefined
      execution.afterPrepare.next(async (value) => {
        initial = value
      })
      await runs.dispatch('run-1')
      const before = await getRun()
      expect(await project(initial!)).toEqual(before)
      expect((await getRun()).applied_exec_seq).toBe(1)
    })
    it('persisted dispatch marker survives a crash before I/O without replay', async () => {
      await claim()
      execution.dispatchScript.fails(new Error('process died before sending'))
      await expect(runs.dispatch('run-1')).rejects.toThrow('process died')
      buildInput.mockRejectedValue(new Error('no rebuild'))
      await factory().dispatch('run-1')
      expect(execution.acceptedCount).toBe(0)
      expect(execution.dispatchScript.calls).toHaveLength(1)
      expect((await getTask()).blocked_reason?.code).toBe('execution_unknown')
      await factory().interrupt('run-1', 'operator-stop')
      expect((await getRun()).status).toBe('interrupted')
    })
    it('member structured report becomes submitted, never done', async () => {
      await repos.withTx((tx) => repos.insertWorkItem(tx, workItemFixture()))
      await claim({ kind: 'member', work_item_id: 'item-1' })
      await runs.dispatch('run-1')
      const submission = {
        run_id: 'run-1',
        summary: 'Evidence',
        artifact_ids: [],
        criteria_evidence: [],
        digest: 'digest',
        submitted_at: clock.now().toISOString(),
      }
      await repos.withTx(async (tx) => {
        await repos.getTask(tx, 'task-1', 'owner-1', true)
        const run = (await repos.getRun(tx, 'run-1'))!
        expect(await repos.saveRun(tx, { ...run, result: submission }, run.applied_exec_seq)).toBe(
          true,
        )
      })
      await finish()
      await apply()
      expect(await repos.withTx((tx) => repos.getWorkItem(tx, 'item-1'))).toMatchObject({
        status: 'submitted',
        result_run_id: 'run-1',
        submission,
      })
      expect((await getTask()).status).not.toBe('done')
    })
    const submission = () => ({
      run_id: 'run-1',
      summary: 'Delivered',
      artifact_ids: [],
      criteria_evidence: [{ criterion: 'Deliver evidence', evidence: 'Checked' }],
      digest: `sha256:${'0'.repeat(64)}`,
      submitted_at: clock.now().toISOString(),
    })
    async function submitCurrent() {
      const machine = createStateMachine({
        repos,
        queue,
        clock,
        lifecycle: guard,
        runs,
        resources: new FakeResourceManager(),
        workflow,
      })
      await machine.agentCommands.submitReview(
        {
          principal: { id: 'owner-1', role: 'user' },
          workspace_id: 'workspace-1',
          session_id: 'session-1',
          execution_id: 'execution-1',
          ownership: {
            turn_owner: 'orchestrator',
            owner: { owner_id: 'owner-1', owner_ref: 'task-1' },
          },
        },
        {
          request_id: 'submit',
          run_ref: {
            task_id: 'task-1',
            run_id: 'run-1',
            session_id: 'session-1',
            dispatch_epoch: 0,
          },
          result: submission(),
          expected_version: (await getTask()).version,
        },
      )
    }
    it.each(['success', 'lost'] as const)(
      'observes submitted turn across %s ACK and restart',
      async (mode) => {
        await claim()
        const dispatch = execution.dispatch.bind(execution)
        vi.spyOn(execution, 'dispatch').mockImplementationOnce(async (input) => {
          const value = await dispatch(input)
          await project(value)
          await submitCurrent()
          await factory().dispatch('run-1')
          if (mode === 'lost') throw new Error('ACK lost')
          return value
        })
        if (mode === 'lost') await expect(runs.dispatch('run-1')).rejects.toThrow('ACK lost')
        else await runs.dispatch('run-1')
        await factory().dispatch('run-1')
        expect(execution.interruptScript.calls).toHaveLength(0)
        expect(execution.dispatchScript.calls).toHaveLength(1)
        await finish()
        await factory().dispatch('run-1')
        expect((await getRun()).status).toBe('succeeded')
        expect((await getRun()).outcome_applied_at).toBeTruthy()
        expect((await getTask()).control_intent).toBe('submit_review')
      },
    )
    it.each([
      'pause',
      'cancel',
      'result_run',
      'epoch',
      'missing_result',
      'wrong_result',
      'binding',
      'old_attempt',
    ] as const)('does not exempt submitted execution after %s changes', async (changeKind) => {
      await claim()
      await runs.dispatch('run-1')
      await submitCurrent()
      if (changeKind === 'pause' || changeKind === 'cancel')
        await change({ control_intent: changeKind, dispatch_epoch: 2 })
      else if (changeKind === 'result_run') await change({ result_run_id: null })
      else if (changeKind === 'epoch') await change({ dispatch_epoch: 2 })
      else
        await repos.withTx(async (tx) => {
          await repos.getTask(tx, 'task-1', 'owner-1', true)
          const run = (await repos.getRun(tx, 'run-1'))!
          if (changeKind === 'missing_result' || changeKind === 'wrong_result')
            expect(
              await repos.saveRun(
                tx,
                {
                  ...run,
                  result:
                    changeKind === 'missing_result' ? null : { ...run.result!, run_id: 'other' },
                },
                run.applied_exec_seq,
              ),
            ).toBe(true)
          else if (changeKind === 'binding') {
            const binding = (await repos.getSession(tx, run.session_id!))!
            await repos.bindSession(tx, { ...binding, current_run_id: null })
          } else
            expect(
              await repos.insertRun(
                tx,
                runFixture({
                  id: 'newer',
                  dispatch_key: 'newer',
                  attempt: 2,
                  status: 'succeeded',
                }),
              ),
            ).toBe(true)
        })
      await factory().dispatch('run-1')
      expect(execution.interruptScript.calls).toHaveLength(1)
      expect(execution.interruptScript.calls[0][0].execution_id).toBe('execution-1')
      expect(execution.dispatchScript.calls).toHaveLength(1)
      expect((await getRun()).status).toBe('interrupted')
    })
    it('keeps unknown submitted execution occupied without resending or inventing success', async () => {
      await claim()
      await runs.dispatch('run-1')
      await submitCurrent()
      await project(execution.emit('execution-1', { status: 'unknown', send_state: 'unknown' }))
      await factory().dispatch('run-1')
      expect((await getRun()).status).toBe('unknown')
      expect(await repos.withTx((tx) => repos.activeRuns(tx, 'task-1'))).toHaveLength(1)
      expect(execution.interruptScript.calls).toHaveLength(0)
      expect(execution.dispatchScript.calls).toHaveLength(1)
      await change({ control_intent: 'cancel', dispatch_epoch: 2 })
      await factory().dispatch('run-1')
      expect(execution.interruptScript.calls).toHaveLength(1)
      expect((await getRun()).status).toBe('unknown')
    })
    it.each([false, true])(
      'submission cannot send queued execution, dispatch marker=%s',
      async (marker) => {
        await claim()
        if (marker) {
          execution.dispatchScript.fails(new Error('before send'))
          await expect(runs.dispatch('run-1')).rejects.toThrow('before send')
        }
        await change({ control_intent: 'submit_review', dispatch_epoch: 1, result_run_id: 'run-1' })
        await repos.withTx(async (tx) => {
          await repos.getTask(tx, 'task-1', 'owner-1', true)
          const run = (await repos.getRun(tx, 'run-1'))!
          expect(
            await repos.saveRun(tx, { ...run, result: submission() }, run.applied_exec_seq),
          ).toBe(true)
        })
        if (marker) {
          await factory().dispatch('run-1')
          expect((await getRun()).status).toBe('interrupted')
        } else {
          await expect(factory().dispatch('run-1')).rejects.toThrow(
            'Run without prepare input is not an unprepared claim',
          )
          expect((await getRun()).status).toBe('queued')
        }
        expect(execution.acceptedCount).toBe(0)
        expect(execution.dispatchScript.calls).toHaveLength(marker ? 1 : 0)
      },
    )
    it('never exempts a member even with matching submission and epoch', async () => {
      await repos.withTx((tx) => repos.insertWorkItem(tx, workItemFixture()))
      await claim({ kind: 'member', work_item_id: 'item-1' })
      await runs.dispatch('run-1')
      await repos.withTx(async (tx) => {
        await repos.getTask(tx, 'task-1', 'owner-1', true)
        const run = (await repos.getRun(tx, 'run-1'))!
        expect(
          await repos.saveRun(tx, { ...run, result: submission() }, run.applied_exec_seq),
        ).toBe(true)
      })
      await change({ control_intent: 'submit_review', dispatch_epoch: 1, result_run_id: 'run-1' })
      await factory().dispatch('run-1')
      expect(execution.interruptScript.calls).toHaveLength(1)
      expect((await getRun()).status).toBe('interrupted')
      expect(execution.acceptedCount).toBe(1)
    })
    it.each(['missing', 'wrong_execution'] as const)(
      'requires the matching durable sending decision: %s',
      async (mode) => {
        await claim()
        await runs.dispatch('run-1')
        await submitCurrent()
        const getCommand = repos.getCommand.bind(repos)
        vi.spyOn(repos, 'getCommand').mockImplementation(async (tx, scope, request) => {
          const receipt = await getCommand(tx, scope, request)
          if (request !== 'dispatch') return receipt
          return mode === 'missing' ? null : { ...receipt!, response: { execution_id: 'other' } }
        })
        await factory().dispatch('run-1')
        expect(execution.interruptScript.calls).toHaveLength(1)
        expect(execution.acceptedCount).toBe(1)
      },
    )
    it.each([
      ['member-1', 1],
      ['workspace-1', 0],
    ] as const)('sealed mount on %s admits only other workspaces', async (workspace_id, count) => {
      const { resourceFixture } = await import('../../test/mocks/fixtures.js')
      await repos.withTx((tx) =>
        repos.insertResource(
          tx,
          resourceFixture({
            type: 'mount',
            workspace_id,
            state: 'sealed',
            operation: 'seal',
            observed_mode: 'read_only',
            external_id: 'sealed-volume',
            op_id: 'seal-1',
            op_attempt: 1,
          }),
        ),
      )
      await claim()
      await runs.dispatch('run-1')
      expect(execution.acceptedCount).toBe(count)
    })
    it('resolved resources are still ineligible for a turn', async () => {
      const { resourceFixture } = await import('../../test/mocks/fixtures.js')
      await repos.withTx((tx) => repos.insertResource(tx, resourceFixture({ state: 'resolved' })))
      await claim()
      await runs.dispatch('run-1')
      expect(execution.acceptedCount).toBe(0)
      expect((await getRun()).status).toBe('queued')
    })
    it('Settings locks precede Task locks within dispatch admission', async () => {
      await claim()
      const order = new Map<object, string[]>()
      const getSettings = repos.getSettings.bind(repos)
      const getTask = repos.getTask.bind(repos)
      vi.spyOn(repos, 'getSettings').mockImplementation(async (tx, lock) => {
        if (lock) order.set(tx, [...(order.get(tx) ?? []), 'settings'])
        return getSettings(tx, lock)
      })
      vi.spyOn(repos, 'getTask').mockImplementation(async (tx, id, ownerId, lock) => {
        if (lock) order.set(tx, [...(order.get(tx) ?? []), 'task'])
        return getTask(tx, id, ownerId, lock)
      })
      await runs.dispatch('run-1')
      const admissions = [...order.values()].filter((locks) => locks.includes('settings'))
      expect(admissions.length).toBeGreaterThan(0)
      for (const locks of admissions) expect(locks.slice(0, 2)).toEqual(['settings', 'task'])
    })
  })
}
