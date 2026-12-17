import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { type MigrationClient, runMigrations } from './migrations.js'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'qap-migrations-'))
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
  vi.restoreAllMocks()
})

describe('injected migration runner', () => {
  it('sorts SQL, skips recorded IDs, injects the key locally and resets search_path before recording', async () => {
    writeFileSync(join(dir, '003_last.sql'), 'SELECT 3')
    writeFileSync(join(dir, '001_existing.sql'), 'SELECT 1')
    writeFileSync(join(dir, '002_next.sql'), 'SELECT 2')
    writeFileSync(join(dir, 'README.md'), 'not SQL')
    const query = vi.fn().mockResolvedValue({ rows: [] })
    query.mockImplementation(async (sql: string) => ({
      rows: sql.startsWith('SELECT id') ? [{ id: '001_existing' }] : [],
    }))
    const client: MigrationClient = { query }
    expect(await runMigrations(client, dir, { credentialEncryptionKey: 'test-only-key' })).toEqual({
      existing: 1,
      applied: 2,
      total: 3,
    })
    expect(query.mock.calls.slice(2)).toEqual([
      ['BEGIN'],
      ['SELECT set_config($1, $2, true)', ['app.credential_encryption_key', 'test-only-key']],
      ['SELECT 2'],
      ['RESET search_path'],
      ['INSERT INTO public.schema_migrations (id) VALUES ($1)', ['002_next']],
      ['COMMIT'],
      ['BEGIN'],
      ['SELECT set_config($1, $2, true)', ['app.credential_encryption_key', 'test-only-key']],
      ['SELECT 3'],
      ['RESET search_path'],
      ['INSERT INTO public.schema_migrations (id) VALUES ($1)', ['003_last']],
      ['COMMIT'],
    ])
  })
  it('rolls back the failing file, preserves the error, and never runs later files', async () => {
    writeFileSync(join(dir, '001_bad.sql'), 'BROKEN SQL')
    writeFileSync(join(dir, '002_later.sql'), 'SELECT 2')
    const failure = new Error('SQL failed')
    const query = vi.fn().mockImplementation(async (sql: string) => {
      if (sql === 'BROKEN SQL') throw failure
      return { rows: [] }
    })
    await expect(runMigrations({ query }, dir)).rejects.toBe(failure)
    expect(query.mock.calls.slice(2)).toEqual([['BEGIN'], ['BROKEN SQL'], ['ROLLBACK']])
  })
  it('does not reapply recorded migrations or inject an absent credential key', async () => {
    writeFileSync(join(dir, '001_applied.sql'), 'SELECT 1')
    const query = vi.fn().mockResolvedValue({ rows: [{ id: '001_applied' }] })
    expect(await runMigrations({ query }, dir)).toEqual({ existing: 1, applied: 0, total: 1 })
    expect(query).toHaveBeenCalledTimes(2)
  })
  it('rejects relative directories before querying', async () => {
    const query = vi.fn()
    await expect(runMigrations({ query }, 'migrations')).rejects.toThrow('must be absolute')
    expect(query).not.toHaveBeenCalled()
  })
})
