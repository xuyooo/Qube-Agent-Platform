import { createHash } from 'node:crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as C from '../../contracts/index.js'
import { FakeAfs } from '../../test/fakes/afs.js'
import { FakeClock } from '../../test/fakes/clock.js'
import { FakeLifecycleGuard, FakeRunLifecycle } from '../../test/fakes/collaborators.js'
import { deferred } from '../../test/fakes/control.js'
import { runFixture, taskFixture } from '../../test/mocks/fixtures.js'
import { createDeliveries } from '../deliveries.js'
import type { QueuePort, Repos } from '../ports.js'
import { createStateMachine } from '../state-machine.js'
import { createResourceManager, resourceRoot, resourceRunPath } from './index.js'
import { scope } from './storage.js'

const owner = { id: 'owner-1', kind: 'owner' as const }
const digest = (text: string) => `sha256:${createHash('sha256').update(text).digest('hex')}`
export function resourceContract(
  label: string,
  ports: () => Promise<{ repos: Repos; queue: QueuePort }>,
  timeoutMs = 100,
) {
  describe(label, () => {
    let repos: Repos
    let queue: QueuePort
    let clock: FakeClock
    let afs: FakeAfs
    let manager: ReturnType<typeof createResourceManager>
    const make = () =>
      createResourceManager({ repos, queue, clock, afs, ownerId: owner.id, timeoutMs })
    const rows = () => repos.withTx((tx) => repos.resources(tx, 'task-1'))
    const operation = async () =>
      repos.withTx(async (tx) => {
        const r = (await repos.resources(tx, 'task-1'))[0]
        return C.AfsOperationSchema.parse(
          (await repos.getCommand(tx, scope(r.id), `operation:${r.op_id}`))?.response,
        )
      })
    async function task(patch: Partial<C.Task>) {
      await repos.withTx(async (tx) => {
        const t = (await repos.getTask(tx, 'task-1', owner.id, true))!
        expect(
          await repos.saveTask(tx, { ...t, ...patch, version: t.version + 1 }, t.version),
        ).toBe(true)
      })
    }
    async function resource(patch: Partial<C.Resource>) {
      await repos.withTx(async (tx) => {
        await repos.getTask(tx, 'task-1', owner.id, true)
        const r = (await repos.resources(tx, 'task-1'))[0]
        expect(
          await repos.saveResource(
            tx,
            { ...r, ...patch, version: r.version + 1 },
            r.op_id,
            r.version,
          ),
        ).toBe(true)
      })
    }
    async function submission(overridePath?: string) {
      await manager.prepare('task-1')
      const op = await operation()
      const artifact: C.Artifact = {
        id: 'artifact-1',
        task_id: 'task-1',
        run_id: 'run-1',
        work_item_id: null,
        path: overridePath ?? `${resourceRunPath(op.path, 'run-1')}/result.txt`,
        checksum: digest('result'),
        size_bytes: 6,
        media_type: 'text/plain',
        created_at: clock.now().toISOString(),
      }
      const value: C.Submission = {
        run_id: 'run-1',
        summary: 'Result',
        artifact_ids: [artifact.id],
        criteria_evidence: [{ criterion: 'Deliver evidence', evidence: 'result.txt' }],
        digest: '',
        submitted_at: clock.now().toISOString(),
      }
      value.digest = digest(
        C.afsArtifactManifest({ operation: op, submission: value, artifacts: [artifact] }),
      )
      await repos.withTx(async (tx) => {
        await repos.getTask(tx, 'task-1', owner.id, true)
        await repos.insertRun(tx, runFixture({ status: 'succeeded', result: value }))
        await repos.insertArtifact(tx, artifact)
      })
      await task({ status: 'in_progress', control_intent: 'submit_review', result_run_id: 'run-1' })
      afs.setFile(artifact.path, 'result')
      return { value, artifact, input: { task_id: 'task-1', submission: value, actor: owner } }
    }
    function certify(value: C.Submission, artifact: C.Artifact) {
      const execute = afs.execute.bind(afs)
      vi.spyOn(afs, 'execute').mockImplementation(async (op) => {
        const result = await execute(op)
        if (op.operation === 'seal')
          afs.certifyArtifacts(
            C.AfsArtifactVerificationInputSchema.parse({
              operation: op,
              submission: value,
              artifacts: [artifact],
            }),
          )
        return result
      })
    }
    beforeEach(async () => {
      ;({ repos, queue } = await ports())
      clock = new FakeClock()
      afs = new FakeAfs(clock)
      manager = make()
      await repos.withTx((tx) => repos.insertTask(tx, taskFixture({ status: 'ready' })))
    })
    it('prepare creates then mounts once; repeats preserve IDs, payloads and monotonic attempt', async () => {
      expect((await manager.prepare('task-1')).state).toBe('ready')
      const r = (await rows())[0]
      expect(r).toMatchObject({ state: 'ready', operation: 'mount', op_attempt: 2 })
      expect(afs.executeScript.calls.map(([o]) => o.operation)).toEqual(['create', 'mount'])
      expect((await operation()).path).toBe(resourceRoot(owner.id, 'task-1'))
      expect((await manager.prepare('task-1')).state).toBe('ready')
      expect(await rows()).toEqual([r])
      expect(afs.executeScript.calls).toHaveLength(2)
    })
    it('serializes concurrent prepare without duplicate AFS effects', async () => {
      await Promise.all([manager.prepare('task-1'), manager.prepare('task-1')])
      await manager.prepare('task-1')
      expect(await rows()).toHaveLength(1)
      expect(afs.executeScript.calls.map(([o]) => o.operation)).toEqual(['create', 'mount'])
    })
    it('does not provision backlog or a task with a control intent', async () => {
      await task({ status: 'backlog' })
      expect((await manager.prepare('task-1')).state).toBe('blocked')
      await task({ status: 'ready', control_intent: 'cancel' })
      expect((await manager.prepare('task-1')).state).toBe('blocked')
      expect(await rows()).toEqual([])
      expect(afs.executeScript.calls).toHaveLength(0)
    })
    it('does not call AFS while holding the database transaction', async () => {
      const original = afs.execute.bind(afs)
      vi.spyOn(afs, 'execute').mockImplementation(async (op) => {
        await repos.withTx((tx) => repos.getTask(tx, 'task-1', owner.id, true))
        return original(op)
      })
      expect((await manager.prepare('task-1')).state).toBe('ready')
    })
    it('records send before timeout, does not resend after factory/provider restart', async () => {
      afs.loseNextAck = true
      expect((await manager.prepare('task-1')).state).toBe('uncertain')
      const op = await operation()
      afs = afs.restart()
      manager = make()
      clock.advance(1000)
      expect((await manager.prepare('task-1')).state).toBe('uncertain')
      expect(await operation()).toEqual(op)
      expect(afs.executeScript.calls).toHaveLength(0)
    })
    it('late response after a bounded timeout cannot erase uncertain occupancy', async () => {
      const gate = afs.executeScript.hold()
      expect((await manager.prepare('task-1')).state).toBe('uncertain')
      gate.resolve({
        outcome: 'confirmed',
        observation: {
          external_id: 'late',
          mode: 'read_write',
          observed_at: clock.now().toISOString(),
          digest: null,
        },
      })
      await Promise.resolve()
      expect((await rows())[0].state).toBe('uncertain')
    })
    it('ro, absent, lease expiry and human resolved evidence do not invalidate an old write', async () => {
      await manager.prepare('task-1')
      await task({ control_intent: 'pause' })
      afs.loseNextAck = true
      await manager.release('task-1')
      const op = await operation()
      await resource({
        state: 'resolved',
        evidence: {
          actor: owner,
          recorded_at: clock.now().toISOString(),
          references: ['restarted'],
          description: 'Operator assertion',
        },
      })
      clock.advance(1_000_000)
      for (const mode of ['read_only', 'absent'] as const) {
        afs.setObservation(op, {
          external_id: op.external_id,
          mode,
          observed_at: clock.now().toISOString(),
          digest: null,
        })
        expect((await manager.probe('task-1')).state).toBe('uncertain')
      }
      expect((await rows())[0].state).toBe('resolved')
    })
    it('permanent bound invalidation plus fresh observation allows a NEW operation', async () => {
      await manager.prepare('task-1')
      await task({ control_intent: 'pause' })
      afs.loseNextAck = true
      await manager.release('task-1')
      const old = await operation()
      afs.invalidateOperation(old)
      afs = afs.restart()
      manager = make()
      expect((await manager.probe('task-1')).state).toBe('blocked')
      expect((await manager.release('task-1')).state).toBe('ready')
      expect((await rows())[0]).toMatchObject({ state: 'released', op_attempt: old.op_attempt + 2 })
      expect(afs.executeScript.calls.every(([o]) => o.op_id !== old.op_id)).toBe(true)
    })
    it('rejects schema-valid invalidation for another operation', async () => {
      afs.loseNextAck = true
      await manager.prepare('task-1')
      const op = await operation()
      vi.spyOn(afs, 'verifyOperation').mockResolvedValue({
        outcome: 'invalidated',
        operation: { ...op, op_attempt: 999 },
        source: 'afs-evidence-v1',
        receipt_id: 'wrong',
        covers_all_late_applications: true,
        checked_at: clock.now().toISOString(),
      })
      expect((await manager.probe('task-1')).state).toBe('uncertain')
    })
    it('invalidation without a fresh trusted observation retains occupancy', async () => {
      afs.loseNextAck = true
      await manager.prepare('task-1')
      afs.invalidateOperation(await operation())
      afs.probeScript.fails()
      expect((await manager.probe('task-1')).state).toBe('uncertain')
    })
    it('a single rejected invocation is not treated as a permanent fence', async () => {
      afs.executeScript.returns({
        outcome: 'rejected',
        definitely_not_applied: true,
        error: 'temporary permission',
      })
      expect((await manager.prepare('task-1')).state).toBe('uncertain')
      expect((await manager.probe('task-1')).state).toBe('uncertain')
    })
    it('release and restore are confirmed sequences with increasing operation generations', async () => {
      await manager.prepare('task-1')
      await task({ control_intent: 'pause' })
      expect((await manager.release('task-1')).state).toBe('ready')
      expect((await rows())[0]).toMatchObject({ state: 'released', op_attempt: 4 })
      await task({ control_intent: 'none', status: 'blocked' })
      expect((await manager.restore('task-1')).state).toBe('ready')
      expect((await rows())[0]).toMatchObject({ state: 'ready', op_attempt: 5 })
    })
    it('denies cross-owner reads and agent-supplied operation authority before AFS', async () => {
      const other = createResourceManager({ repos, queue, clock, afs, ownerId: 'other' })
      await expect(other.prepare('task-1')).rejects.toMatchObject({ body: { status: 404 } })
      await manager.prepare('task-1')
      const r = (await rows())[0]
      await expect(
        manager.operate({
          task_id: r.task_id,
          resource_id: r.id,
          op_id: r.op_id!,
          expected_version: r.version,
          actor: { id: 'agent', kind: 'agent' },
        }),
      ).rejects.toMatchObject({ body: { status: 404 } })
      expect(afs.executeScript.calls).toHaveLength(2)
    })
    it('rejects stale operation IDs and versions', async () => {
      await manager.prepare('task-1')
      const r = (await rows())[0]
      await expect(
        manager.operate({
          task_id: r.task_id,
          resource_id: r.id,
          op_id: r.op_id!,
          expected_version: r.version - 1,
          actor: owner,
        }),
      ).rejects.toMatchObject({ body: { status: 409 } })
    })
    it('counter exhaustion does not wrap or send another mutation', async () => {
      await manager.prepare('task-1')
      await resource({ op_attempt: 2147483647 })
      await task({ control_intent: 'pause' })
      await expect(manager.release('task-1')).rejects.toMatchObject({ body: { status: 409 } })
      expect(afs.executeScript.calls).toHaveLength(2)
    })
    it('seals and freshly verifies a persistent immutable review snapshot; repeat does not reseal', async () => {
      const f = await submission()
      certify(f.value, f.artifact)
      expect((await manager.seal(f.input)).state).toBe('ready')
      const calls = afs.executeScript.calls.length
      expect((await manager.seal(f.input)).state).toBe('ready')
      manager = make()
      expect((await manager.verify(f.input)).state).toBe('ready')
      expect(afs.executeScript.calls).toHaveLength(calls)
      expect(afs.artifactReadScript.calls).toHaveLength(3)
    })
    it('serves only the current verified final file through review and acceptance', async () => {
      const f = await submission()
      certify(f.value, f.artifact)
      const readArtifact = vi.fn(async () => Buffer.from('result'))
      const service = createDeliveries(repos, Object.assign(afs, { readArtifact }))
      const download = () =>
        service.download({ ownerId: owner.id, actor: owner }, 'task-1', f.artifact.id)
      await expect(download()).rejects.toMatchObject({ body: { status: 404 } })
      expect((await manager.seal(f.input)).state).toBe('ready')
      await task({ status: 'in_review', control_intent: 'none' })
      expect(await (await download()).text()).toBe('result')
      await task({ status: 'done' })
      expect(await (await download()).text()).toBe('result')
      await task({ status: 'blocked', result_run_id: null })
      await expect(download()).rejects.toMatchObject({ body: { status: 404 } })
      expect(readArtifact).toHaveBeenCalledTimes(2)
    })
    it('current ro and matching probe.digest without a snapshot are insufficient', async () => {
      const f = await submission()
      expect((await manager.seal(f.input)).state).toBe('blocked')
      const op = await operation()
      afs.setObservation(op, {
        external_id: op.external_id,
        mode: 'read_only',
        observed_at: clock.now().toISOString(),
        digest: f.value.digest,
      })
      expect((await manager.verify(f.input)).state).toBe('blocked')
    })
    it('fresh byte changes or unsafe paths invalidate a sealed review', async () => {
      const f = await submission()
      certify(f.value, f.artifact)
      await manager.seal(f.input)
      afs.setFile(f.artifact.path, 'edited')
      expect((await manager.verify(f.input)).state).toBe('blocked')
    })
    it('rejects a different snapshot even with the same manifest', async () => {
      const f = await submission()
      certify(f.value, f.artifact)
      await manager.seal(f.input)
      const op = await operation()
      afs.certifyArtifacts(
        C.AfsArtifactVerificationInputSchema.parse({
          operation: op,
          submission: f.value,
          artifacts: [f.artifact],
        }),
        'replacement',
      )
      expect((await manager.verify(f.input)).state).toBe('blocked')
    })
    it('rejects forged receipt binding and changed submissions', async () => {
      const f = await submission()
      certify(f.value, f.artifact)
      await manager.seal(f.input)
      const verify = afs.verifyArtifacts.bind(afs)
      vi.spyOn(afs, 'verifyArtifacts').mockImplementation(async (input) => {
        const value = await verify(input)
        return value.outcome === 'verified' ? { ...value, run_id: 'different-run' } : value
      })
      expect((await manager.verify(f.input)).state).toBe('blocked')
      await expect(
        manager.verify({ ...f.input, submission: { ...f.value, summary: 'tampered' } }),
      ).rejects.toThrow()
    })
    it('does not restore/release a resource during review or after accepted done', async () => {
      const f = await submission()
      certify(f.value, f.artifact)
      await manager.seal(f.input)
      await task({ status: 'in_review', control_intent: 'none' })
      expect((await manager.restore('task-1')).state).toBe('blocked')
      expect((await manager.release('task-1')).state).toBe('blocked')
      expect((await manager.verify(f.input)).state).toBe('ready')
      await task({ status: 'done' })
      expect((await manager.release('task-1')).state).toBe('blocked')
    })
    it('Task changes while bytes are verified prevent a ready receipt', async () => {
      const f = await submission()
      certify(f.value, f.artifact)
      await manager.seal(f.input)
      afs.artifactReadScript.next(async () => {
        await task({ control_intent: 'cancel' })
      })
      expect((await manager.verify(f.input)).state).toBe('blocked')
    })
    it('rejects active execution before sealing', async () => {
      const f = await submission()
      await repos.withTx((tx) =>
        repos.insertRun(tx, runFixture({ id: 'run-2', attempt: 2, dispatch_key: 'dispatch-2' })),
      )
      expect((await manager.seal(f.input)).state).toBe('blocked')
      expect(afs.executeScript.calls).toHaveLength(2)
    })
    it('restore/release race cannot start competing writes on the same target', async () => {
      await manager.prepare('task-1')
      await task({ control_intent: 'pause' })
      const entered = deferred<void>()
      const gate = afs.executeScript.hold()
      const execute = afs.execute.bind(afs)
      vi.spyOn(afs, 'execute').mockImplementation((op) => {
        entered.resolve()
        return execute(op)
      })
      const releasing = manager.release('task-1')
      await entered.promise
      expect((await manager.restore('task-1')).state).toBe('pending')
      gate.resolve({ outcome: 'uncertain', error: 'lost' })
      expect((await releasing).state).toBe('uncertain')
      expect((await operation()).operation).toBe('unmount')
    })

    it('rolls resource intent, events and queued work back together on queue failure', async () => {
      const enqueue = queue.enqueue.bind(queue)
      vi.spyOn(queue, 'enqueue').mockImplementation(async (tx, job) => {
        await enqueue(tx, job)
        throw new Error('after queue insertion')
      })
      await expect(manager.prepare('task-1')).rejects.toThrow('after queue insertion')
      expect(await rows()).toEqual([])
      expect(
        (await repos.withTx((tx) => repos.events(tx, 'task-1', { limit: 100 }))).items,
      ).toEqual([])
      expect(afs.executeScript.calls).toHaveLength(0)
    })
    it('rejects another run directory and rolls back the seal intent', async () => {
      const f = await submission(`${resourceRoot(owner.id, 'task-1')}/runs/other/file.txt`)
      await expect(manager.seal(f.input)).rejects.toThrow()
      expect((await rows())[0]).toMatchObject({ state: 'ready', op_attempt: 2 })
      expect(afs.executeScript.calls).toHaveLength(2)
    })
    it('unsafe snapshot paths and read-only propagation drift block acceptance', async () => {
      const f = await submission()
      certify(f.value, f.artifact)
      await manager.seal(f.input)
      const op = await operation()
      afs.setObservation(op, {
        external_id: op.external_id,
        mode: 'read_write',
        observed_at: clock.now().toISOString(),
        digest: null,
      })
      expect((await manager.verify(f.input)).state).toBe('blocked')
      afs.setObservation(op, {
        external_id: op.external_id,
        mode: 'read_only',
        observed_at: clock.now().toISOString(),
        digest: null,
      })
      afs.setFile(f.artifact.path, 'result', true)
      afs.certifyArtifacts(
        C.AfsArtifactVerificationInputSchema.parse({
          operation: op,
          submission: f.value,
          artifacts: [f.artifact],
        }),
      )
      expect((await manager.verify(f.input)).state).toBe('blocked')
    })
    it('a resource CAS change during artifact validation cannot return ready', async () => {
      const f = await submission()
      certify(f.value, f.artifact)
      await manager.seal(f.input)
      afs.artifactReadScript.next(async () => {
        await resource({ error: 'concurrent change' })
      })
      expect((await manager.verify(f.input)).state).toBe('blocked')
    })

    it('works with the actual T1 two-phase accept and resource CAS', async () => {
      const f = await submission()
      certify(f.value, f.artifact)
      await manager.seal(f.input)
      await task({ status: 'in_review', control_intent: 'none' })
      const machine = createStateMachine({
        repos,
        queue,
        clock,
        resources: manager,
        lifecycle: new FakeLifecycleGuard(),
        runs: new FakeRunLifecycle(),
        workflow: {
          template_id: 'test',
          version: '1',
          digest: 'test',
          coordinator_prompt: '',
          member_prompt: '',
          max_parallel_members: 1,
        },
      })
      const initial = await repos.withTx((tx) => repos.getTask(tx, 'task-1', owner.id, true))
      const command = {
        command: 'accept' as const,
        request_id: 'accept',
        expected_version: initial!.version,
        result_run_id: 'run-1',
        submission_digest: f.value.digest,
      }
      const snapshot = await repos.withTx((tx) => machine.reviewSnapshot(tx, initial!, command))
      const receipt = await machine.verifyReview(snapshot, owner)
      await repos.withTx(async (tx) => {
        const latest = (await repos.getTask(tx, 'task-1', owner.id, true))!
        await machine.apply(tx, latest, command, owner, receipt)
      })
      expect(
        (await repos.withTx((tx) => repos.getTask(tx, 'task-1', owner.id, false)))!.status,
      ).toBe('done')
    })
    it('persisted unsent intent survives a crash and sends its original payload once', async () => {
      const get = repos.getSettings.bind(repos)
      let calls = 0
      const spy = vi.spyOn(repos, 'getSettings').mockImplementation(async (tx, lock) => {
        if (++calls === 2) throw new Error('crash before send transaction')
        return get(tx, lock)
      })
      await expect(manager.prepare('task-1')).rejects.toThrow('crash before send transaction')
      const original = await operation()
      expect((await rows())[0].state).toBe('creating')
      expect(afs.executeScript.calls).toHaveLength(0)
      spy.mockRestore()
      manager = make()
      expect((await manager.prepare('task-1')).state).toBe('ready')
      expect(afs.executeScript.calls[0][0]).toEqual(original)
    })
    it('cancel before send terminates the unsent intent without AFS; release is idempotent', async () => {
      const get = repos.getSettings.bind(repos)
      let calls = 0
      const spy = vi.spyOn(repos, 'getSettings').mockImplementation(async (tx, lock) => {
        const settings = await get(tx, lock)
        if (++calls === 2) {
          const t = (await repos.getTask(tx, 'task-1', owner.id, true))!
          await repos.saveTask(
            tx,
            { ...t, control_intent: 'cancel', version: t.version + 1 },
            t.version,
          )
        }
        return settings
      })
      expect((await manager.prepare('task-1')).state).toBe('blocked')
      spy.mockRestore()
      expect((await manager.release('task-1')).state).toBe('ready')
      expect((await manager.release('task-1')).state).toBe('ready')
      expect((await rows())[0].state).toBe('released')
      expect(afs.executeScript.calls).toHaveLength(0)
    })
    it('a committed send with rolled-back result cannot be replayed on restart', async () => {
      const enqueue = queue.enqueue.bind(queue)
      let calls = 0
      const spy = vi.spyOn(queue, 'enqueue').mockImplementation(async (tx, job) => {
        const result = await enqueue(tx, job)
        if (++calls === 2) throw new Error('result commit failed')
        return result
      })
      await expect(manager.prepare('task-1')).rejects.toThrow('result commit failed')
      const op = await operation()
      spy.mockRestore()
      clock.advance(10000)
      manager = make()
      expect((await manager.prepare('task-1')).state).toBe('uncertain')
      expect(afs.executeScript.calls).toHaveLength(1)
      afs.invalidateOperation(op)
      await manager.probe('task-1')
      expect((await manager.prepare('task-1')).state).toBe('ready')
      expect(afs.executeScript.calls.map(([o]) => o.operation)).toEqual(['create', 'mount'])
    })
    it('cached timestamps cannot pass fresh review verification', async () => {
      const f = await submission()
      certify(f.value, f.artifact)
      await manager.seal(f.input)
      const oldTime = clock.now().toISOString()
      clock.advance(1000)
      afs.probeScript.returns({
        external_id: (await rows())[0].external_id,
        mode: 'read_only',
        observed_at: oldTime,
        digest: f.value.digest,
      })
      expect((await manager.verify(f.input)).state).toBe('blocked')
    })
    it('disabled settings stop new resource writes but still allow safe release', async () => {
      await manager.prepare('task-1')
      await repos.withTx(async (tx) => {
        const settings = await repos.getSettings(tx, true)
        await repos.saveSettings(
          tx,
          { ...settings, lifecycle: 'disabled', version: settings.version + 1 },
          settings.version,
        )
      })
      expect((await manager.prepare('task-1')).state).toBe('blocked')
      await task({ control_intent: 'cancel' })
      expect((await manager.release('task-1')).state).toBe('ready')
    })

    it('a truly delayed old provider mutation stays fenced after a newer release', async () => {
      await manager.prepare('task-1')
      await task({ control_intent: 'pause' })
      const execute = afs.execute.bind(afs)
      let gate: ReturnType<FakeAfs['hold']> | undefined
      let pending: ReturnType<FakeAfs['execute']> | undefined
      let old: C.AfsOperation | undefined
      vi.spyOn(afs, 'execute').mockImplementation((op) => {
        if (!old) {
          old = op
          gate = afs.hold(op.op_id)
          pending = execute(op)
          return pending
        }
        return execute(op)
      })
      expect((await manager.release('task-1')).state).toBe('uncertain')
      afs.invalidateOperation(old!)
      await manager.probe('task-1')
      expect((await manager.release('task-1')).state).toBe('ready')
      const settled = (await rows())[0]
      gate!.resolve()
      expect(await pending).toMatchObject({ outcome: 'rejected', definitely_not_applied: true })
      expect(await rows()).toEqual([settled])
      expect((await manager.probe('task-1')).state).toBe('ready')
    })
    it('a schema-valid observation for another external object cannot settle a mutation', async () => {
      await manager.prepare('task-1')
      await task({ control_intent: 'pause' })
      afs.executeScript.returns({
        outcome: 'confirmed',
        observation: {
          external_id: 'another-object',
          mode: 'absent',
          observed_at: clock.now().toISOString(),
          digest: null,
        },
      })
      expect((await manager.release('task-1')).state).toBe('uncertain')
    })

    it('rejects an older submission after a newer coordinator attempt has completed', async () => {
      const f = await submission()
      await repos.withTx((tx) =>
        repos.insertRun(
          tx,
          runFixture({ id: 'run-2', attempt: 2, dispatch_key: 'dispatch-2', status: 'succeeded' }),
        ),
      )
      await expect(manager.seal(f.input)).rejects.toThrow('older coordinator attempt')
      expect(afs.executeScript.calls).toHaveLength(2)
      expect((await rows())[0]).toMatchObject({ state: 'ready', op_attempt: 2 })
    })
  })
}
