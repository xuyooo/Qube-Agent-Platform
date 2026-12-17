import { expect, it } from 'vitest'
import {
  runtimeContract,
  runtimeInput,
} from '../../../plugins/teamwork/test/contracts/runtime.contract.js'
import { FakeRuntime } from '../../../plugins/teamwork/test/fakes/runtime.js'
import { HttpRuntime } from './http-runtime.js'
import { runtimeFixture } from './runtime-fixture.js'

const options = {
  workspace: 'workspace-1',
  owner: { owner_id: 'owner-1', owner_ref: 'task-1' },
  caller: { actor_id: 'owner-1', service_id: 'core' },
  prompt: 'Fixture',
}
runtimeContract('External-runner fixture over F1 HTTP', async () => {
  const fake = new FakeRuntime()
  const server = await fake.listen()
  const fixture = await runtimeFixture(new HttpRuntime(server.url, fake.token), options)
  return {
    ...fixture,
    close: async () => {
      try {
        await fixture.close()
      } finally {
        await server.close()
      }
    },
  }
})
it('namespaces cases, preserves returned identities and cleans only its own work', async () => {
  const fake = new FakeRuntime()
  const server = await fake.listen()
  try {
    const http = new HttpRuntime(server.url, fake.token)
    const a = await runtimeFixture(http, options)
    const b = await runtimeFixture(http, options)
    const first = await a.runtime.dispatch(runtimeInput())
    const second = await b.runtime.dispatch(runtimeInput())
    expect(first.session_id).not.toBe(second.session_id)
    expect(
      await a.runtime.lookup({
        dispatch_key: first.dispatch_key,
        expected_runtime_instance_id: a.instanceId,
      }),
    ).toEqual({ outcome: 'found', execution: first })
    await a.close()
    expect(fake.facts.get(first.dispatch_key)?.status).toBe('interrupted')
    expect(fake.facts.get(second.dispatch_key)?.status).toBe('running')
    await b.close()
  } finally {
    await server.close()
  }
})
it('cleanup reports missing facts after ACK loss instead of assuming stopped', async () => {
  const fake = new FakeRuntime()
  const server = await fake.listen()
  try {
    const fixture = await runtimeFixture(new HttpRuntime(server.url, fake.token), options)
    fake.loseNextAck = true
    await expect(fixture.runtime.dispatch(runtimeInput())).rejects.toMatchObject({ status: 503 })
    fake.forget([...fake.facts.keys()][0])
    await expect(fixture.close()).rejects.toThrow('manual inspection')
    expect(fake.acceptedCount).toBe(1)
  } finally {
    await server.close()
  }
})
