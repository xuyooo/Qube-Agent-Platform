import type { PgBoss } from 'pg-boss'
import { PageQuerySchema } from '../contracts/index.js'
import { RECONCILE_QUEUE } from '../server/db/queue.js'
import type { Clock, QueuePort, Reconciler, Repos } from '../server/ports.js'
import { createReconcileWorker } from './reconcile.js'
import { createSweepWorker } from './sweep.js'

export const SWEEP_QUEUE = 'teamwork-sweep'
export type TeamworkBoss = Pick<
  PgBoss,
  'send' | 'createQueue' | 'getQueueStats' | 'updateQueue' | 'work' | 'offWork' | 'schedule'
>

export interface TeamworkWorkerDependencies {
  /** Already started by Host, on the same database as repos. */
  boss: TeamworkBoss
  repos: Repos
  queue: QueuePort
  clock: Clock
  forOwner(ownerId: string): Reconciler
}

/** Queue creation is explicit registration, not a pool/boss start or migration.
 * Keep standard policy: D1 receipts, rather than pg-boss singleton drops, own
 * reconcile deduplication. Reject an incompatible existing immutable policy. */
export async function prepareTeamworkQueues(boss: TeamworkBoss): Promise<void> {
  const options = { retryLimit: 5, retryDelay: 10, retryBackoff: true }
  for (const name of [RECONCILE_QUEUE, SWEEP_QUEUE]) {
    await boss.createQueue(name, options)
    // pg-boss loads queue metadata through its pool even for transactional sends.
    // Populate that cache before a writer can hold a pool connection and task locks.
    const queue = await boss.getQueueStats(name)
    if (queue.policy !== 'standard')
      throw new Error(`Teamwork requires a standard durable queue: ${name}`)
    await boss.updateQueue(name, options)
  }
}

/** No timers or consumers until start(). Host must await stop() before releasing
 * shared dependencies. Stops only this registration's worker IDs, not pg-boss,
 * queues, persisted jobs, or the cluster-wide periodic schedule. */
export function createTeamworkWorkers(deps: TeamworkWorkerDependencies) {
  const reconcile = createReconcileWorker(deps)
  const sweep = createSweepWorker(deps)
  const registrations: { name: string; id: string }[] = []
  let ready = false
  let stopping = false
  let starting: Promise<void> | undefined
  let stoppingPromise: Promise<void> | undefined

  async function removeWorkers() {
    const failures: unknown[] = []
    for (const entry of [...registrations]) {
      try {
        await deps.boss.offWork(entry.name, { id: entry.id, wait: true })
        registrations.splice(registrations.indexOf(entry), 1)
      } catch (error) {
        failures.push(error)
      }
    }
    if (failures.length) throw new AggregateError(failures, 'Teamwork worker shutdown failed')
  }

  return {
    get ready() {
      return ready
    },
    start(): Promise<void> {
      if (stopping) return Promise.reject(new Error('Teamwork workers are stopping'))
      if (starting) return starting
      starting = (async () => {
        try {
          await prepareTeamworkQueues(deps.boss)
          const reconcileId = await deps.boss.work<unknown, void>(
            RECONCILE_QUEUE,
            { batchSize: 1 },
            async (jobs) => {
              for (const job of jobs) await reconcile(job)
              // pg-boss acknowledges after this resolves; thrown failures retry.
            },
          )
          registrations.push({ name: RECONCILE_QUEUE, id: reconcileId })
          const sweepId = await deps.boss.work<unknown, void>(
            SWEEP_QUEUE,
            { batchSize: 1 },
            async (jobs) => {
              for (const job of jobs) {
                const query = PageQuerySchema.parse(job.data)
                const result = await sweep(query)
                if (result.next_cursor !== null) {
                  // Persist continuation before acknowledging the current page.
                  // A crash after send can replay a page; D1 wake receipts absorb it.
                  const id = await deps.boss.send(SWEEP_QUEUE, {
                    limit: 100,
                    cursor: result.next_cursor,
                  })
                  if (!id) throw new Error('Teamwork sweep continuation was not persisted')
                }
              }
            },
          )
          registrations.push({ name: SWEEP_QUEUE, id: sweepId })
          // Durable cron starts each scan from the beginning; offset-page changes
          // and exhausted retries recover on the next scan, never via fake facts.
          await deps.boss.schedule(SWEEP_QUEUE, '* * * * *', { limit: 100 }, { tz: 'UTC' })
          if (!(await deps.boss.send(SWEEP_QUEUE, { limit: 100 })))
            throw new Error('Initial Teamwork sweep was not persisted')
          ready = !stopping
        } catch (error) {
          ready = false
          try {
            await removeWorkers()
          } catch (cleanupError) {
            stopping = true
            throw new AggregateError([error, cleanupError], 'Teamwork worker registration failed')
          }
          starting = undefined
          throw error
        }
      })()
      return starting
    },
    stop(): Promise<void> {
      stopping = true
      ready = false
      if (!stoppingPromise) {
        stoppingPromise = (async () => {
          // Startup failure is delivered to start's caller. Still retry cleanup.
          if (starting) await starting.catch(() => {})
          await removeWorkers()
        })().catch((error) => {
          stoppingPromise = undefined
          throw error
        })
      }
      return stoppingPromise
    },
  }
}

export type TeamworkWorkers = ReturnType<typeof createTeamworkWorkers>
