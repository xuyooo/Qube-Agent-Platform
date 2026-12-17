import * as C from '../../contracts/index.js'
import { authorize, fail } from '../authz.js'
import type { AfsPort } from '../ports.js'
import { allPages } from '../state-machine.js'
import {
  type Storage,
  hash,
  observationInput,
  outcome,
  resourceRunPath,
  same,
  scope,
} from './storage.js'

/** Validates both the persisted review and its immutable byte snapshot outside DB locks. */
export function reviews(s: Storage, afs: AfsPort) {
  async function input(
    tx: C.Tx,
    task: C.Task,
    submission: C.Submission,
    resource: C.Resource,
    operation: C.AfsOperation,
  ): Promise<C.AfsArtifactVerificationInput> {
    const run = await s.repos.getRun(tx, submission.run_id)
    if (
      !run ||
      run.task_id !== task.id ||
      run.status !== 'succeeded' ||
      !same(run.result, submission) ||
      (await s.repos.activeRuns(tx, task.id)).length
    )
      fail('invalid_transition', 'Submission binding changed or execution has not stopped')
    if (run.kind === 'member') {
      const item = run.work_item_id && (await s.repos.getWorkItem(tx, run.work_item_id))
      if (
        !item ||
        item.task_id !== task.id ||
        item.assignee_id !== resource.workspace_id ||
        item.status !== 'submitted' ||
        item.result_run_id !== run.id ||
        !same(item.submission, submission) ||
        !run.outcome_applied_at ||
        task.control_intent !== 'none' ||
        !['in_progress', 'blocked'].includes(task.status)
      )
        fail('invalid_transition', 'Member submission changed')
    } else {
      if (
        run.work_item_id ||
        resource.workspace_id !== task.coordinator_id ||
        !(
          (task.control_intent === 'submit_review' &&
            ['in_progress', 'blocked'].includes(task.status)) ||
          (task.status === 'in_review' && task.control_intent === 'none')
        ) ||
        task.result_run_id !== submission.run_id
      )
        fail('invalid_transition', 'Review is not current or execution has not stopped')
      const history = await allPages((query) => s.repos.runs(tx, task.id, query))
      if (history.some((other) => other.work_item_id === null && other.attempt > run.attempt))
        fail('invalid_transition', 'Submission is from an older coordinator attempt')
      const items = await allPages((query) => s.repos.workItems(tx, task.id, query))
      if (
        items.some((i) => i.required && i.status !== 'done') ||
        task.acceptance.some((c) => !submission.criteria_evidence.some((e) => e.criterion === c))
      )
        fail('invalid_transition', 'Required work or review evidence is incomplete')
    }
    const artifacts = (await allPages((query) => s.repos.artifacts(tx, task.id, query)))
      .filter((a) => submission.artifact_ids.includes(a.id))
      .sort((a, b) => a.id.localeCompare(b.id))
    const result = C.AfsArtifactVerificationInputSchema.parse({ operation, submission, artifacts })
    if (
      resource.external_id !== operation.external_id ||
      artifacts.some(
        (a) =>
          a.work_item_id !== run.work_item_id ||
          !a.path.startsWith(`${resourceRunPath(operation.path, run.id)}/`),
      )
    )
      fail('invalid_transition', 'Artifact is outside the submitted run directory')
    return result
  }
  const key = (op: C.AfsOperation) => `review:${op.op_id}`
  async function freeze(
    tx: C.Tx,
    task: C.Task,
    r: C.Resource,
    op: C.AfsOperation,
    submission: C.Submission,
  ) {
    const value = await input(tx, task, submission, r, op)
    await s.record(tx, r, key(op), value)
    return value
  }
  async function verify(raw: C.ReviewInput): Promise<C.ResourceOutcome> {
    const review = C.ReviewInputSchema.parse(raw)
    authorize({ ownerId: s.ownerId, actor: review.actor })
    const before = await s.repos.withTx(async (tx) => {
      const task = await s.task(tx, review.task_id)
      const rows = await s.rows(tx, task)
      const r = rows[0]
      if (!r || r.state !== 'sealed' || r.observed_mode !== 'read_only') return { rows }
      const op = await s.operation(tx, task, r)
      const value = await input(tx, task, review.submission, r, op)
      const frozen = await s.repos.getCommand(tx, scope(r.id), key(op))
      if (!same(frozen?.response, value)) fail('invalid_transition', 'Frozen review changed')
      return { rows, task, r, value }
    })
    if (!before.value || !before.r || !before.task) return outcome(before.rows, 'blocked')
    const { value, r } = before
    const since = s.now()
    const observed = C.AfsObservationSchema.safeParse(
      await s.bounded(() => afs.probe(observationInput(value.operation))),
    )
    const receipt = C.AfsArtifactVerificationOutcomeSchema.safeParse(
      await s.bounded(() => afs.verifyArtifacts(value)),
    )
    const proof = receipt.success && receipt.data.outcome === 'verified' ? receipt.data : null
    const valid =
      observed.success &&
      s.fresh(observed.data.observed_at, since) &&
      observed.data.mode === 'read_only' &&
      observed.data.external_id === r.external_id &&
      proof &&
      same(proof.operation, value.operation) &&
      proof.run_id === value.submission.run_id &&
      proof.submitted_at === value.submission.submitted_at &&
      proof.digest === value.submission.digest &&
      s.fresh(proof.checked_at, since)
    return s.repos.withTx(async (tx) => {
      const task = await s.task(tx, review.task_id)
      const rows = await s.rows(tx, task)
      const latest = rows[0]
      if (!latest || !same(task, before.task) || !same(latest, r)) return outcome(rows, 'blocked')
      const fresh = await input(tx, task, review.submission, latest, value.operation)
      if (!same(fresh, value) || !valid || !proof) return outcome(rows, 'blocked')
      // Snapshot identity is immutable across repeated verify, even if a provider supplies
      // a different schema-valid snapshot with the same manifest digest.
      const binding = { input: value, snapshot_id: proof.snapshot_id, source: proof.source }
      const saved = await s.repos.getCommand(tx, scope(r.id), `snapshot:${value.operation.op_id}`)
      if (saved && !same(saved.response, binding)) return outcome(rows, 'blocked')
      await s.record(tx, r, `snapshot:${value.operation.op_id}`, binding)
      if (value.artifacts.length)
        await s.record(tx, r, `delivery:${value.submission.run_id}`, {
          op_id: value.operation.op_id,
        })
      await s.record(tx, r, `verification:${hash(JSON.stringify(proof))}`, proof)
      // Do not touch Task/version: T1 owns its accept CAS after this call returns.
      return outcome(rows, 'ready')
    })
  }
  return { input, freeze, verify }
}
