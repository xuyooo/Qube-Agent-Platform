import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: { dedupe: ['vitest'] },
  root: fileURLToPath(new URL('../../', import.meta.url)),
  test: {
    include: ['server/db/*.test.ts'],
    testTimeout: 60_000,
    hookTimeout: 120_000,
    fileParallelism: false,
  },
})
