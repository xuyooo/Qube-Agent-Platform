import { type PageQuery, PageQuerySchema } from '../contracts/index.js'
import type { Clock, QueuePort, Repos } from '../server/ports.js'
import { wakeTask } from '../server/reconcile/wake.js'

/** One bounded page per invocation. Host persists/feeds next_cursor until null;
 * each periodic scan starts without a cursor. Replaying a page is safe. */
export function createSweepWorker({
  repos,
  queue,
  clock,
}: { repos: Repos; queue: QueuePort; clock: Clock }) {
  return async (raw: PageQuery = {}) => {
    const query = PageQuerySchema.parse(raw)
    return repos.withTx(async (tx) => {
      await repos.getSettings(tx, true)
      const page = await repos.unsettledTasks(tx, query)
      let wakeRequests = 0
      for (const candidate of page.items) {
        const task = await repos.getTask(tx, candidate.id, candidate.owner_id, true)
        if (
          !task ||
          ['done', 'cancelled'].includes(task.status) ||
          (task.status === 'backlog' && task.control_intent !== 'cancel')
        )
          continue
        await wakeTask(queue, tx, task, clock.now().getTime())
        wakeRequests++
      }
      return {
        next_cursor: page.next_cursor,
        candidates: page.items.length,
        wake_requests: wakeRequests,
      }
    })
  }
}
