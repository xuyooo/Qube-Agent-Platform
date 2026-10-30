import { describe } from 'vitest'
import { RECONCILE_QUEUE, createQueue, createRepos } from '../../server/db/index.js'
import { agentContract } from './agent.contract.js'
describe.skipIf(!process.env.TEST_DATABASE_URL)('agent commands on isolated real PG', () => {
  agentContract('D1 + pg-boss', async () => {
    const { createTestDatabase } = await import(
      '../../../../control-plane/test/teamwork/db-harness.js'
    )
    const db = await createTestDatabase(process.env.TEST_DATABASE_URL!)
    try {
      await db.boss.createQueue(RECONCILE_QUEUE)
    } catch (error) {
      await db.close()
      throw error
    }
    return { repos: createRepos(db.pool), queue: createQueue(db.boss), close: db.close }
  })
})
