import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

// Explicit opt-in only: *.live.ts is never collected by the default unit suite.
export default defineConfig({
  root: fileURLToPath(new URL('../../', import.meta.url)),
  test: {
    include: ['test/managed-runtime/runtime.live.ts'],
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
})
