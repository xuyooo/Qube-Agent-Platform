import { FakeQueue, InMemoryRepos } from '../../test/fakes/repos.js'
import { resourceContract } from './resources.contract.js'
resourceContract('T3 on shared in-memory repositories', async () => {
  const repos = new InMemoryRepos()
  return { repos, queue: new FakeQueue(repos) }
})
