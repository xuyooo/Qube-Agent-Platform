import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
if (!process.env.TEST_DATABASE_URL) {
  console.error('TEST_DATABASE_URL is required. T3 PostgreSQL tests were NOT run.')
  process.exit(1)
}
const result = spawnSync(
  process.execPath,
  [
    fileURLToPath(new URL('../../node_modules/vitest/vitest.mjs', import.meta.url)),
    'run',
    '--config',
    'server/resources/vitest.config.mts',
    'server/resources/resources.pg.test.ts',
  ],
  { cwd: fileURLToPath(new URL('../../', import.meta.url)), env: process.env, stdio: 'inherit' },
)
if (result.error) throw result.error
process.exit(result.status ?? 1)
