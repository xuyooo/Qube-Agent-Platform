import { FakeQueue, InMemoryRepos } from '../fakes/repos.js'
import { reviewContract } from './review.contract.js'
reviewContract('T1 review with F1 ports', async () => {
  const repos = new InMemoryRepos()
  return { repos, queue: new FakeQueue(repos) }
})
