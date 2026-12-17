import { expect, it } from 'vitest'
import { RuntimeKindSchema } from '../../../internal/types/managed-execution.js'
import { runtimeContract } from '../../../plugins/teamwork/test/contracts/runtime.contract.js'
import { HttpRuntime } from './http-runtime.js'
import { runtimeFixture } from './runtime-fixture.js'

function required(name: string) {
  const value = process.env[name]
  if (!value) throw new Error(`Required environment variable: ${name}`)
  return value
}
const kind = RuntimeKindSchema.parse(required('MANAGED_RUNTIME_KIND'))
const http = new HttpRuntime(
  required('MANAGED_RUNTIME_URL'),
  required('MANAGED_RUNTIME_TOKEN'),
  10_000,
)
const options = {
  workspace: required('MANAGED_RUNTIME_WORKSPACE_ID'),
  owner: {
    owner_id: required('MANAGED_RUNTIME_OWNER_ID'),
    owner_ref: required('MANAGED_RUNTIME_OWNER_REF'),
  },
  caller: {
    actor_id: required('MANAGED_RUNTIME_ACTOR_ID'),
    service_id: required('MANAGED_RUNTIME_SERVICE_ID'),
  },
  prompt: required('MANAGED_RUNTIME_PROMPT'),
}
async function checkCapabilities() {
  expect(await http.capabilities()).toMatchObject({
    runtime: kind,
    protocol_major: 1,
    dispatch_deduplication: true,
    execution_lookup: true,
    atomic_fence: true,
    targeted_interrupt: true,
  })
}
it('requires all capabilities for the selected runtime', checkCapabilities)
runtimeContract(`${kind}: explicit external HTTP`, async () => {
  await checkCapabilities()
  return runtimeFixture(http, options)
})
