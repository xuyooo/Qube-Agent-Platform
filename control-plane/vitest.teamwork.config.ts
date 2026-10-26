import { defineConfig } from 'vitest/config'

// Local, real PostgreSQL only. Never use deployed E2E setup or default unit discovery.
export default defineConfig({
  test: {
    include: ['test/teamwork/**/*.test.ts'],
    setupFiles: ['./test/teamwork/setup.ts'],
    testTimeout: 30_000,
    hookTimeout: 120_000,
    fileParallelism: false,
  },
})
