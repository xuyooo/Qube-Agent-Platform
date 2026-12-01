import { ReconcileJobSchema, type ReconcileOutcome } from '../contracts/index.js'
import type { Reconciler, Repos } from '../server/ports.js'

/** Data supplied by the Host's durable queue consumer, never an HTTP body. The
 * queue job is acknowledged only after this handler resolves; errors propagate. */
export interface PersistedReconcileJob {
  id: string
  data: unknown
}

export function createReconcileWorker(deps: {
  repos: Repos
  forOwner(ownerId: string): Reconciler
}) {
  return async (persisted: PersistedReconcileJob): Promise<ReconcileOutcome> => {
    if (!persisted.id) throw new Error('Durable queue job identity required')
    const job = ReconcileJobSchema.parse(persisted.data)
    const task = await deps.repos.withTx((tx) =>
      deps.repos.getTask(tx, job.task_id, job.owner_id, false),
    )
    // Removed tasks are harmless queue tombstones. Wrong owner never gains access.
    if (!task) return { task_id: job.task_id, state: 'idle', next_run_at: null }
    return deps.forOwner(task.owner_id).reconcile({ ...job, owner_id: task.owner_id })
  }
}
