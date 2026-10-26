import { readFileSync, readdirSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import type { PoolClient } from 'pg'

export type MigrationClient = Pick<PoolClient, 'query'>
export interface MigrationOptions {
  credentialEncryptionKey?: string
}

/** No connection creation or environment lookup: the caller owns the client. */
export async function runMigrations(
  client: MigrationClient,
  dir: string,
  options: MigrationOptions = {},
) {
  if (!isAbsolute(dir)) throw new Error('Migration directory must be absolute')
  await client.query(`
    CREATE TABLE IF NOT EXISTS public.schema_migrations (
      id TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ DEFAULT NOW()
    )
  `)
  const { rows } = await client.query<{ id: string }>(
    'SELECT id FROM public.schema_migrations ORDER BY id',
  )
  const applied = new Set(rows.map((r) => r.id))
  const files = readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort()
  let newCount = 0
  for (const file of files) {
    const id = file.replace('.sql', '')
    if (applied.has(id)) continue
    const sql = readFileSync(join(dir, file), 'utf-8')
    try {
      await client.query('BEGIN')
      if (options.credentialEncryptionKey) {
        await client.query('SELECT set_config($1, $2, true)', [
          'app.credential_encryption_key',
          options.credentialEncryptionKey,
        ])
      }
      await client.query(sql)
      // The squashed baseline changes the session search_path; restore it before
      // bookkeeping and before returning the connection to its caller.
      await client.query('RESET search_path')
      await client.query('INSERT INTO public.schema_migrations (id) VALUES ($1)', [id])
      await client.query('COMMIT')
      console.log(`[db] migration applied: ${file}`)
      newCount++
    } catch (error) {
      await client.query('ROLLBACK')
      console.error(`[db] migration failed: ${file}`, error)
      throw error
    }
  }
  console.log(`[db] migrations: ${applied.size} existing, ${newCount} new, ${files.length} total`)
  return { existing: applied.size, applied: newCount, total: files.length }
}
