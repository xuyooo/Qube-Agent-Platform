import { join } from 'node:path'
import pg from 'pg'
import { dbQueryDuration } from '../../lib/metrics'
import { runMigrations } from './migrations.js'

const _pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL || 'postgresql://tos:tos@localhost:5432/tos',
  max: 35,
})

// Wrap pool.query to observe DB query duration
const origQuery = _pool.query.bind(_pool)
_pool.query = ((...args: any[]) => {
  const start = Date.now()
  const result = (origQuery as any)(...args)
  if (result && typeof result.then === 'function') {
    result.then(
      () => dbQueryDuration.observe((Date.now() - start) / 1000),
      () => dbQueryDuration.observe((Date.now() - start) / 1000),
    )
  }
  return result
}) as typeof _pool.query

export const pool = _pool

// Run SQL migrations from control-plane/migrations/
export async function initDb() {
  const client = await pool.connect()
  try {
    await runMigrations(client, join(process.cwd(), 'migrations'), {
      credentialEncryptionKey: process.env.CREDENTIAL_ENCRYPTION_KEY,
    })
  } finally {
    client.release()
  }
}

export function generateId(): string {
  return Math.random().toString(36).substring(2, 10)
}
