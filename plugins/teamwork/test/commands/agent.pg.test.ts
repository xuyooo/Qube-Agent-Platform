import { describe } from 'vitest'
import { createQueue, createRepos } from '../../server/db/index.js'
import { prepareTeamworkQueues } from '../../worker/register.js'
import { agentContract } from './agent.contract.js'
describe.skipIf(!process.env.TEST_DATABASE_URL)('agent commands on isolated real PG', () => {
  agentContract('D1 + pg-boss', async () => {
    const { createTestDatabase } = await import(
      '../../../../control-plane/test/teamwork/db-harness.js'
    )
    const db = await createTestDatabase(process.env.TEST_DATABASE_URL!)
    try {
      await prepareTeamworkQueues(db.boss)
    } catch (error) {
      await db.close()
      throw error
    }
    return { repos: createRepos(db.pool), queue: createQueue(db.boss), close: db.close }
  })
})
