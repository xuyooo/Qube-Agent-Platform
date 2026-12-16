import { randomUUID } from 'node:crypto'
import * as C from '../../contracts/index.js'
import { CommandError, authorize, fail } from '../authz.js'
import type { ResourceManager } from '../ports.js'
import { reviews } from './review.js'
import {
  type ResourceDependencies,
  actor,
  observationInput,
  outcome,
  same,
  scope,
  storage,
  unsettled,
} from './storage.js'
export { resourceRoot, resourceRunPath } from './storage.js'
export type { ResourceDependencies } from './storage.js'

type Action = C.AfsOperation['operation']
export function createResourceManager(deps: ResourceDependencies): ResourceManager {
  const s = storage(deps)
  const { repos, afs, clock } = deps
  const review = reviews(s, afs)
  async function allowed(tx: C.Tx, t: C.Task, action: Action, settings: C.PluginSettings) {
    const active = await repos.activeRuns(tx, t.id)
    const member = deps.workspaceId !== undefined && s.workspace(t) !== t.coordinator_id
    if (!member || !['create', 'mount'].includes(action)) {
      if (active.length) return false
    } else {
      for (const run of active) {
        const item = run.work_item_id ? await repos.getWorkItem(tx, run.work_item_id) : null
        if ((item?.assignee_id ?? t.coordinator_id) === s.workspace(t)) return false
      }
    }
    if (action === 'unmount' || action === 'revoke')
      return (
        t.status !== 'done' &&
        (['pause', 'cancel'].includes(t.control_intent) ||
          t.status === 'cancelled' ||
          (member && t.control_intent === 'submit_review'))
      )
    if (settings.lifecycle === 'disabled') return false
    if (action === 'seal')
      return (
        ['in_progress', 'blocked'].includes(t.status) &&
        (t.control_intent === 'submit_review' ||
          (deps.workspaceId !== undefined && t.control_intent === 'none'))
      )
    return t.control_intent === 'none' && ['ready', 'in_progress', 'blocked'].includes(t.status)
  }
  async function read(id: string) {
    return repos.withTx(async (tx) => s.rows(tx, await s.task(tx, id)))
  }
  async function operate(raw: C.ResourceOperationInput): Promise<C.ResourceOutcome> {
    const input = C.ResourceOperationInputSchema.parse(raw)
    if (!same(input.actor, actor)) authorize({ actor: input.actor, ownerId: s.ownerId })
    const start = await repos.withTx(async (tx) => {
      const settings = await repos.getSettings(tx, true)
      const task = await s.task(tx, input.task_id)
      const rows = await s.rows(tx, task)
      const r = rows.find((r) => r.id === input.resource_id)
      if (!r) fail('not_found', 'Resource not found')
      if (r.op_id !== input.op_id || r.version !== input.expected_version)
        fail('version_conflict', 'Resource operation changed')
      const op = await s.operation(tx, task, r)
      if (!unsettled(r) || ['uncertain', 'resolved'].includes(r.state)) return { rows }
      const sent = await repos.getCommand(tx, scope(r.id), `sent:${op.op_id}`)
      if (sent) return { rows }
      if (!(await allowed(tx, task, op.operation, settings))) {
        const stopped = await s.save(tx, task, r, {
          state: 'failed',
          lease_until: null,
          error: 'Send was never authorized before control changed',
        })
        await s.record(tx, stopped, `not-sent:${op.op_id}`, op)
        return { rows: [stopped], blocked: true }
      }
      if (op.operation === 'seal') {
        const frozen = await repos.getCommand(tx, scope(r.id), `review:${op.op_id}`)
        const value = C.AfsArtifactVerificationInputSchema.parse(frozen?.response)
        if (!same(value, await review.input(tx, task, value.submission, r, op)))
          fail('invalid_transition', 'Review changed before seal')
      }
      await s.record(tx, r, `sent:${op.op_id}`, op)
      return { rows, r, op }
    })
    if (!start.op || !start.r) {
      if (start.blocked) return outcome(start.rows, 'blocked')
      return probe(input.task_id)
    }
    const { op, r } = start
    // Durable send decision precedes I/O. Never replay this op after ACK loss/crash.
    const since = s.now()
    const parsed = C.AfsOutcomeSchema.safeParse(await s.bounded(() => afs.execute(op)))
    return repos.withTx(async (tx) => {
      const task = await s.task(tx, input.task_id)
      const rows = await s.rows(tx, task)
      const latest = rows.find((v) => v.id === r.id)
      if (!latest || !same(latest, r)) return outcome(rows)
      let patch: Partial<C.Resource> = {
        state: 'uncertain',
        lease_until: null,
        error: 'Operation result is uncertain; authoritative invalidation required',
      }
      if (parsed.success && parsed.data.outcome === 'confirmed') {
        const o = parsed.data.observation
        const expected =
          op.operation === 'seal'
            ? 'read_only'
            : ['unmount', 'revoke'].includes(op.operation)
              ? 'absent'
              : 'read_write'
        if (
          s.fresh(o.observed_at, since) &&
          o.external_id &&
          (op.external_id === null || o.external_id === op.external_id) &&
          o.mode === expected
        ) {
          patch = {
            state:
              op.operation === 'seal'
                ? 'sealed'
                : op.operation === 'revoke'
                  ? 'released'
                  : ['create', 'unmount'].includes(op.operation)
                    ? 'pending'
                    : 'ready',
            external_id: o.external_id,
            observed_mode: o.mode,
            observed_at: o.observed_at,
            lease_until: null,
            error: null,
          }
          await s.record(tx, latest, `confirmed:${op.op_id}`, parsed.data)
        }
      }
      const next = await s.save(tx, task, latest, patch)
      return outcome([next])
    })
  }
  async function probe(taskId: string): Promise<C.ResourceOutcome> {
    const before = await repos.withTx(async (tx) => {
      const task = await s.task(tx, taskId)
      const rows = await s.rows(tx, task)
      const r = rows[0]
      if (!r?.op_id || (r.state === 'released' && !r.external_id)) return { rows }
      const op = await s.operation(tx, task, r)
      const sent = await repos.getCommand(tx, scope(r.id), `sent:${op.op_id}`)
      if (unsettled(r) && !sent) return { rows }
      if (
        unsettled(r) &&
        r.lease_until &&
        Date.parse(r.lease_until) > clock.now().getTime() &&
        !['uncertain', 'resolved'].includes(r.state)
      )
        return { rows }
      return { rows, task, r, op }
    })
    if (!before.r || !before.op) return outcome(before.rows)
    const { r, op } = before
    const since = s.now()
    const recovering = unsettled(r)
    const invalidation = recovering
      ? C.AfsInvalidationOutcomeSchema.safeParse(await s.bounded(() => afs.verifyOperation(op)))
      : null
    const proof =
      invalidation?.success &&
      invalidation.data.outcome === 'invalidated' &&
      same(invalidation.data.operation, op) &&
      s.fresh(invalidation.data.checked_at, since)
        ? invalidation.data
        : null
    const observed = C.AfsObservationSchema.safeParse(
      await s.bounded(() => afs.probe(observationInput(op, r.external_id))),
    )
    return repos.withTx(async (tx) => {
      const task = await s.task(tx, taskId)
      const rows = await s.rows(tx, task)
      const latest = rows[0]
      if (!latest || !same(latest, r)) return outcome(rows)
      const observation = observed.success ? observed.data : null
      const bound =
        observation &&
        s.fresh(observation.observed_at, since) &&
        observation.mode !== 'unknown' &&
        observation.external_id &&
        (r.external_id ? observation.external_id === r.external_id : op.operation === 'create')
      if (recovering) {
        if (!proof || !bound) {
          if (r.state === 'uncertain' || r.state === 'resolved') return outcome(rows, 'uncertain')
          return outcome([
            await s.save(tx, task, r, {
              state: 'uncertain',
              lease_until: null,
              error: 'No authoritative invalidation and fresh bound observation',
            }),
          ])
        }
        await s.record(tx, r, `invalidated:${op.op_id}`, proof)
        // Invalidation prevents FUTURE effects; it is not a successful mount/seal/revoke.
        // A new operation must establish the requested state after this observation.
        return outcome(
          [
            await s.save(tx, task, r, {
              state: 'failed',
              lease_until: null,
              external_id: observation.external_id,
              observed_mode: observation.mode,
              observed_at: observation.observed_at,
              error: 'Old operation invalidated; a new operation is required',
              evidence: {
                actor,
                recorded_at: proof.checked_at,
                description: 'Authoritative permanent operation invalidation',
                references: [proof.receipt_id],
              },
            }),
          ],
          'blocked',
        )
      }
      const expected =
        r.state === 'sealed'
          ? 'read_only'
          : r.state === 'ready' || (r.state === 'pending' && r.operation === 'create')
            ? 'read_write'
            : 'absent'
      if (!bound || observation.mode !== expected) {
        const mode = bound ? observation.mode : 'unknown'
        const error = 'Current resource observation does not match its confirmed state'
        const changed = r.observed_mode !== mode || r.error !== error
        return outcome(
          changed
            ? [
                await s.save(tx, task, r, {
                  observed_mode: mode,
                  observed_at: observed.success ? observed.data.observed_at : null,
                  error,
                }),
              ]
            : rows,
          'blocked',
        )
      }
      // Record actual permission propagation without converting observation into
      // a mutation result, permanent fence, or proof of artifact immutability.
      if (r.observed_mode !== observation.mode || (r.error && r.state !== 'failed'))
        return outcome([
          await s.save(tx, task, r, {
            observed_mode: observation.mode,
            observed_at: observation.observed_at,
            error: null,
          }),
        ])
      return outcome(rows)
    })
  }
  async function consume(taskId: string, r: C.Resource) {
    try {
      return await operate({
        task_id: taskId,
        resource_id: r.id,
        op_id: r.op_id!,
        expected_version: r.version,
        actor,
      })
    } catch (error) {
      // Another worker may have advanced the intent between these short transactions.
      // Observe its result; never retry its mutation.
      if (error instanceof CommandError && error.body.code === 'version_conflict')
        return probe(taskId)
      throw error
    }
  }
  async function drive(
    taskId: string,
    mode: 'prepare' | 'restore' | 'release',
  ): Promise<C.ResourceOutcome> {
    // At most create+mount or unmount+revoke. No automatic mutation retry loop.
    for (let step = 0; step < 2; step++) {
      const selected = await repos.withTx(async (tx) => {
        const settings = await repos.getSettings(tx, true)
        const task = await s.task(tx, taskId)
        let rows = await s.rows(tx, task)
        let r = rows[0]
        if (!r) {
          if (mode !== 'prepare' || !(await allowed(tx, task, 'create', settings)))
            return { rows, state: 'blocked' as const }
          r = C.ResourceSchema.parse({
            id: randomUUID(),
            task_id: task.id,
            workspace_id: s.workspace(task),
            type: 'mount',
            version: 0,
            external_id: null,
            state: 'pending',
            operation: null,
            op_id: null,
            op_attempt: 0,
            lease_until: null,
            observed_mode: 'unknown',
            observed_at: null,
            replaced_by: null,
            evidence: null,
            error: null,
            created_at: s.now(),
            updated_at: s.now(),
          })
          await repos.insertResource(tx, r)
          rows = [r]
        }
        if (unsettled(r)) return { rows, r }
        if (mode === 'release' && r.state === 'released') return { rows, state: 'ready' as const }
        if (mode !== 'release' && r.state === 'ready')
          return {
            rows,
            state: (await allowed(tx, task, 'mount', settings))
              ? ('ready' as const)
              : ('blocked' as const),
          }
        if (mode === 'prepare' && (r.state === 'sealed' || r.state === 'released'))
          return { rows, state: 'blocked' as const }
        const action: Action =
          mode === 'release'
            ? r.operation === 'unmount' && r.state === 'pending'
              ? 'revoke'
              : 'unmount'
            : r.external_id
              ? 'mount'
              : 'create'
        if (!r.external_id && mode === 'release') {
          const sent = r.op_id && (await repos.getCommand(tx, scope(r.id), `sent:${r.op_id}`))
          if (sent || !(await allowed(tx, task, 'unmount', settings)))
            return { rows, state: 'blocked' as const }
          return {
            rows: [
              await s.save(tx, task, r, { state: 'released', lease_until: null, error: null }),
            ],
            state: 'ready' as const,
            noTarget: true,
          }
        }
        if (!(await allowed(tx, task, action, settings))) return { rows, state: 'blocked' as const }
        const next = await s.intent(tx, task, r, action)
        return { rows: [next.resource], r: next.resource }
      })
      if (selected.state)
        return selected.state === 'ready' && !selected.noTarget
          ? probe(taskId)
          : outcome(selected.rows, selected.state)
      if (!selected.r?.op_id) return outcome(selected.rows)
      const r = selected.r
      const result = await consume(taskId, r)
      if (result.state !== 'pending') return result
      // Only a confirmed create/unmount advances to its next step; in-flight waits retain occupancy.
      if (result.resources.some(unsettled)) return result
    }
    return outcome(await read(taskId))
  }
  async function seal(raw: C.ReviewInput): Promise<C.ResourceOutcome> {
    const input = C.ReviewInputSchema.parse(raw)
    authorize({ ownerId: s.ownerId, actor: input.actor })
    const selected = await repos.withTx(async (tx) => {
      const settings = await repos.getSettings(tx, true)
      const task = await s.task(tx, input.task_id)
      const rows = await s.rows(tx, task)
      const r = rows[0]
      if (!r) return { rows }
      if (r.state === 'sealed') return { rows, sealed: true }
      if (unsettled(r)) return { rows, r }
      if (!r.external_id || !(await allowed(tx, task, 'seal', settings))) return { rows }
      const next = await s.intent(tx, task, r, 'seal')
      await review.freeze(tx, task, next.resource, next.operation, input.submission)
      return { rows: [next.resource], r: next.resource }
    })
    if (selected.sealed) return review.verify(input)
    if (!selected.r?.op_id) return outcome(selected.rows, 'blocked')
    const r = selected.r
    const result = await consume(input.task_id, r)
    return result.resources[0]?.state === 'sealed'
      ? review.verify(input)
      : result.state === 'ready'
        ? outcome(result.resources, 'blocked')
        : result
  }
  return {
    prepare: (id) => drive(id, 'prepare'),
    restore: (id) => drive(id, 'restore'),
    release: (id) => drive(id, 'release'),
    operate,
    probe,
    seal,
    verify: review.verify,
  }
}
