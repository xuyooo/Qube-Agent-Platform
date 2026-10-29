import { FakeQueue, InMemoryRepos } from '../../test/fakes/repos.js'
import { lifecycleContract } from './lifecycle.contract.js'

lifecycleContract('T2 with F1 repositories/execution', async () => {
  const repos = new InMemoryRepos()
  return { repos, queue: new FakeQueue(repos) }
})
