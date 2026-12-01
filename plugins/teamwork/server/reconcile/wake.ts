import type { Task, Tx } from '../../contracts/index.js'
import type { QueuePort } from '../ports.js'

export const WAKE_INTERVAL_MS = 10_000

/** All callers use the same future bucket and payload. D1's durable receipt coalesces
 * concurrent events/sweeps; a consumed past bucket is never used for a new wake. */
export async function wakeTask(
  queue: QueuePort,
  tx: Tx,
  task: Pick<Task, 'id' | 'owner_id'>,
  now: number,
  earliest = now,
): Promise<string> {
  const due = new Date(
    (Math.floor(Math.max(now, earliest) / WAKE_INTERVAL_MS) + 1) * WAKE_INTERVAL_MS,
  ).toISOString()
  await queue.enqueue(tx, {
    task_id: task.id,
    owner_id: task.owner_id,
    reason: 'sweep',
    dedupe_key: JSON.stringify(['teamwork-wake', task.owner_id, task.id, due]),
    not_before: due,
  })
  return due
}
