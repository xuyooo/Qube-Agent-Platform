import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'
import { FakeRuntime } from '../../../plugins/teamwork/test/fakes/runtime.js'

it('executes the explicit live configuration end to end against F1 loopback (not a real runtime)', async () => {
  const fake = new FakeRuntime()
  const server = await fake.listen()
  const cp = fileURLToPath(new URL('../../', import.meta.url))
  try {
    const result = await promisify(execFile)(
      process.execPath,
      ['node_modules/vitest/vitest.mjs', 'run', '-c', 'test/managed-runtime/vitest.live.config.ts'],
      {
        cwd: cp,
        timeout: 30_000,
        windowsHide: true,
        env: {
          ...process.env,
          MANAGED_RUNTIME_KIND: 'claude-code',
          MANAGED_RUNTIME_URL: server.url,
          MANAGED_RUNTIME_TOKEN: fake.token,
          MANAGED_RUNTIME_WORKSPACE_ID: 'workspace-1',
          MANAGED_RUNTIME_OWNER_ID: 'owner-1',
          MANAGED_RUNTIME_OWNER_REF: 'task-1',
          MANAGED_RUNTIME_ACTOR_ID: 'owner-1',
          MANAGED_RUNTIME_SERVICE_ID: 'core',
          MANAGED_RUNTIME_PROMPT: 'F1 deterministic fake',
          NO_COLOR: '1',
        },
      },
    )
    expect(result.stdout).toContain('8 passed')
    expect(fake.acceptedCount).toBe(4)
    expect([...fake.facts.values()].every((f) => f.status === 'interrupted')).toBe(true)
  } finally {
    await server.close()
  }
}, 40_000)
