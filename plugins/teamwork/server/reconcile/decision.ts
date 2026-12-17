import type { Resource, Run, Task } from '../../contracts/index.js'

export const terminalRun = (run: Run) => ['succeeded', 'failed', 'interrupted'].includes(run.status)
export const currentResources = (rows: Resource[]) =>
  rows.filter((r) => !r.replaced_by && r.state !== 'orphan')
export const latestCoordinator = (runs: Run[]) =>
  runs.filter((r) => r.work_item_id === null).sort((a, b) => b.attempt - a.attempt)[0]

export interface Snapshot {
  task: Task
  runs: Run[]
  resources: Resource[]
  hasPendingInputs: boolean
}
export type Decision =
  | { action: 'idle' }
  | { action: 'runs'; runs: Run[] }
  | { action: 'release' }
  | { action: 'review'; run: Run }
  | { action: 'prepare'; retry: boolean }
  | { action: 'block'; code: 'review_failed'; message: string }

/** Decisions use persisted facts only. No clock reads, I/O or execution projection. */
export function decide({ task, runs, hasPendingInputs }: Snapshot, now: number): Decision {
  const active = runs.filter((r) => !terminalRun(r))
  if (active.length) return { action: 'runs', runs: active }
  if (task.status === 'done' || task.status === 'cancelled') return { action: 'idle' }
  if (task.control_intent === 'pause' || task.control_intent === 'cancel')
    return { action: 'release' }
  const latest = latestCoordinator(runs)
  if (task.control_intent === 'submit_review') {
    if (
      latest?.id === task.result_run_id &&
      latest.status === 'succeeded' &&
      latest.result &&
      latest.outcome_applied_at &&
      task.dispatch_epoch === latest.dispatch_epoch + 1
    )
      return { action: 'review', run: latest }
    return {
      action: 'block',
      code: 'review_failed',
      message: 'Selected submission did not finish successfully',
    }
  }
  if (task.status === 'backlog' || task.status === 'in_review') return { action: 'idle' }
  const retry =
    task.status === 'blocked' &&
    task.blocked_reason?.code === 'execution_failed' &&
    latest?.status === 'failed' &&
    latest.failure?.safe_to_retry === true &&
    !!latest.outcome_applied_at &&
    !latest.pending_resolution &&
    !!latest.next_retry_at
  if (retry && latest?.next_retry_at)
    return Date.parse(latest.next_retry_at) <= now
      ? { action: 'prepare', retry: true }
      : { action: 'idle' }
  if (
    task.status === 'ready' ||
    (task.status === 'blocked' &&
      ['waiting_resource', 'resource_uncertain', 'resource_failed'].includes(
        task.blocked_reason?.code ?? '',
      ))
  )
    return { action: 'prepare', retry: false }
  const awaitingSubmission =
    task.status === 'in_progress' ||
    (task.status === 'blocked' && task.blocked_reason?.code === 'review_failed')
  if (
    awaitingSubmission &&
    !task.result_run_id &&
    latest?.status === 'succeeded' &&
    latest.outcome_applied_at &&
    latest.dispatch_epoch === task.dispatch_epoch
  ) {
    if (hasPendingInputs) return { action: 'prepare', retry: false }
    if (task.status === 'in_progress')
      return {
        action: 'block',
        code: 'review_failed',
        message: 'Execution ended; an explicit submission is required',
      }
  }
  return { action: 'idle' }
}

export function summarize(rows: Resource[]): Task['resources'] {
  const current = currentResources(rows)
  return {
    total: current.length,
    ready: current.filter((r) => r.state === 'ready').length,
    uncertain: current.filter((r) => ['uncertain', 'resolved'].includes(r.state)).length,
    failed: current.filter((r) => r.state === 'failed').length,
    readonly: current.filter((r) => r.observed_mode === 'read_only').length,
  }
}
