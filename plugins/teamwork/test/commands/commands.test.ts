import { FakeQueue, InMemoryRepos } from '../fakes/repos.js'
import { commandContract } from './commands.contract.js'
commandContract('T1 with F1 transactional ports', async () => {
  const repos = new InMemoryRepos()
  const queue = new FakeQueue(repos)
  return { repos, queue, jobs: async () => repos.committedJobs().map((entry) => entry.job) }
})
