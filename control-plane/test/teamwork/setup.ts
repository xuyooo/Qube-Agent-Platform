import { afterAll, beforeAll } from 'vitest'
import { type TestDatabase, createTestDatabase } from './db-harness.js'

let database: TestDatabase | undefined
beforeAll(async () => {
  const url = process.env.TEST_DATABASE_URL
  if (!url)
    throw new Error(
      'TEST_DATABASE_URL is required; test:teamwork never uses DATABASE_URL or PGlite',
    )
  database = await createTestDatabase(url)
})
afterAll(async () => {
  await database?.close()
})
export function getTestDatabase(): TestDatabase {
  if (!database) throw new Error('Teamwork PostgreSQL setup did not complete')
  return database
}
