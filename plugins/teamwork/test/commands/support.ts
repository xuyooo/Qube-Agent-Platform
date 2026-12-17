import { createCommands } from '../../server/commands.js'
import type { QueuePort, Repos } from '../../server/ports.js'
import { createStateMachine } from '../../server/state-machine.js'
import { FakeClock } from '../fakes/clock.js'
import {
  FakeLifecycleGuard,
  FakeResourceManager,
  FakeRunLifecycle,
} from '../fakes/collaborators.js'
import { FakeExecution } from '../fakes/execution.js'
import { FakeQueue, InMemoryRepos } from '../fakes/repos.js'

export const principal = { actor: { id: 'owner-1', kind: 'owner' as const }, ownerId: 'owner-1' }
export function setup(ports?: { repos: Repos; queue: QueuePort }) {
  const clock = new FakeClock()
  const memory = ports ? null : new InMemoryRepos(clock)
  const repos = ports?.repos ?? memory!
  const queue = ports?.queue ?? new FakeQueue(memory!)
  const lifecycle = new FakeLifecycleGuard()
  const resources = new FakeResourceManager()
  const runs = new FakeRunLifecycle()
  const execution = new FakeExecution(clock)
  let denyWorkspace = false
  const machine = createStateMachine({
    repos,
    queue,
    clock,
    lifecycle,
    resources,
    runs,
    workflow: {
      template_id: 't',
      version: '1',
      digest: 'template-digest',
      coordinator_prompt: 'Plan',
      member_prompt: 'Execute',
      max_parallel_members: 1,
    },
  })
  const service = createCommands({
    repos,
    queue,
    clock,
    machine,
    execution,
    authorizeWorkspace: async () => !denyWorkspace,
  })
  return {
    repos,
    queue,
    clock,
    lifecycle,
    resources,
    runs,
    execution,
    machine,
    service,
    memory,
    revokeWorkspace: () => {
      denyWorkspace = true
    },
  }
}
export const draft = {
  request_id: 'create-1',
  title: 'Task',
  brief: '',
  acceptance: ['Evidence'],
  coordinator_id: 'workspace-1',
}
