import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

if (!process.env.TEST_DATABASE_URL) {
  console.error('TEST_DATABASE_URL is required. T1 PostgreSQL tests were NOT run.')
  process.exit(1)
}
const root = fileURLToPath(new URL('../../', import.meta.url))
const cli = fileURLToPath(new URL('../../node_modules/vitest/vitest.mjs', import.meta.url))
const result = spawnSync(
  process.execPath,
  [cli, 'run', 'test/commands/commands.pg.test.ts', 'test/commands/agent.pg.test.ts'],
  {
    cwd: root,
    env: process.env,
    stdio: 'inherit',
  },
)
if (result.error) throw result.error
process.exit(result.status ?? 1)
