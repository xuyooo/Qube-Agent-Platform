import { FakeQueue, InMemoryRepos } from '../fakes/repos.js'
import { agentContract } from './agent.contract.js'
agentContract('authenticated agent commands with F1', async () => {
  const repos = new InMemoryRepos()
  return { repos, queue: new FakeQueue(repos) }
})
