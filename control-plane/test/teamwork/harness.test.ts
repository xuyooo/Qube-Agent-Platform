import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SendOptions } from 'pg-boss'
import { expect, it } from 'vitest'
import { runMigrations } from '../../src/services/db/migrations.js'
import { migrationsDirectory } from './db-harness.js'
import { getTestDatabase } from './setup.js'

it('connects only to its generated database and applies every real migration exactly once', async () => {
  const db = getTestDatabase()
  const a = await db.pool.connect()
  const b = await db.pool.connect().catch((error) => {
    a.release()
    throw error
  })
  try {
    const first = await a.query('SELECT current_database() AS name, pg_backend_pid() AS pid')
    const second = await b.query('SELECT current_database() AS name, pg_backend_pid() AS pid')
    expect(first.rows[0].name).toBe(db.name)
    expect(second.rows[0].name).toBe(db.name)
    expect(first.rows[0].pid).not.toBe(second.rows[0].pid)
    const expected = readdirSync(migrationsDirectory)
      .filter((f) => f.endsWith('.sql'))
      .map((f) => f.slice(0, -4))
      .sort()
    expect(
      (await a.query('SELECT id FROM public.schema_migrations ORDER BY id')).rows.map((r) => r.id),
    ).toEqual(expected)
    expect(await runMigrations(a, migrationsDirectory)).toEqual({
      existing: expected.length,
      applied: 0,
      total: expected.length,
    })
    expect(
      (await a.query("SELECT extname FROM pg_extension WHERE extname = 'pgcrypto'")).rowCount,
    ).toBe(1)
    expect((await a.query('SHOW search_path')).rows[0].search_path).not.toBe('')
  } finally {
    a.release()
    b.release()
  }
})

it('rolls back a failing migration including its DDL and ledger entry', async () => {
  const db = getTestDatabase()
  const dir = mkdtempSync(join(tmpdir(), 'qap-failed-migration-'))
  const client = await db.pool.connect()
  try {
    writeFileSync(
      join(dir, '999_f0_rollback.sql'),
      'CREATE TABLE public.f0_failed_migration(id integer); SELECT f0_intentionally_missing_function();',
    )
    await expect(runMigrations(client, dir)).rejects.toMatchObject({ code: '42883' })
    expect(
      (await client.query("SELECT to_regclass('public.f0_failed_migration') AS name")).rows[0].name,
    ).toBeNull()
    expect(
      (await client.query("SELECT id FROM public.schema_migrations WHERE id = '999_f0_rollback'"))
        .rowCount,
    ).toBe(0)
  } finally {
    client.release()
    rmSync(dir, { recursive: true, force: true })
  }
})

it('proves two-client claim contention using observed lock wait, then releases exactly one winner', async () => {
  const db = getTestDatabase()
  await db.pool.query(
    'CREATE TABLE public.f0_claim_smoke(id integer PRIMARY KEY, owner text); INSERT INTO public.f0_claim_smoke VALUES (1, NULL)',
  )
  const a = await db.pool.connect()
  const b = await db.pool.connect().catch((error) => {
    a.release()
    throw error
  })
  let contender: Promise<{ rowCount: number | null }> | undefined
  try {
    await a.query('BEGIN')
    await b.query('BEGIN')
    await b.query("SET LOCAL statement_timeout = '15s'")
    const winnerPid = (await a.query('SELECT pg_backend_pid() AS pid')).rows[0].pid
    const loserPid = (await b.query('SELECT pg_backend_pid() AS pid')).rows[0].pid
    expect(winnerPid).not.toBe(loserPid)
    expect(
      (
        await a.query(
          "UPDATE public.f0_claim_smoke SET owner='a' WHERE id=1 AND owner IS NULL RETURNING owner",
        )
      ).rowCount,
    ).toBe(1)
    const pending = b.query(
      "UPDATE public.f0_claim_smoke SET owner='b' WHERE id=1 AND owner IS NULL RETURNING owner",
    )
    contender = pending
    // Attach rejection immediately; cleanup releases the blocker before awaiting it.
    void pending.catch(() => {})
    const deadline = Date.now() + 10_000
    let blocked = false
    while (Date.now() < deadline) {
      const observed = await db.pool.query(
        'SELECT $1::int = ANY(pg_blocking_pids($2::int)) AS blocked',
        [winnerPid, loserPid],
      )
      if (observed.rows[0].blocked) {
        blocked = true
        break
      }
    }
    expect(blocked, 'the second backend must actually wait on the first backend').toBe(true)
    await a.query('COMMIT')
    expect((await pending).rowCount).toBe(0)
    await b.query('COMMIT')
    expect(
      (await db.pool.query('SELECT owner FROM public.f0_claim_smoke WHERE id=1')).rows[0].owner,
    ).toBe('a')
  } finally {
    try {
      await a.query('ROLLBACK')
    } finally {
      a.release()
      await contender?.catch(() => {})
      try {
        await b.query('ROLLBACK')
      } finally {
        b.release()
      }
    }
  }
})

it('enqueues through the transaction client: rollback hides the job, commit makes it claimable', async () => {
  const db = getTestDatabase()
  const queue = 'f0-transaction-smoke'
  await db.boss.createQueue(queue)
  const writer = await db.pool.connect()
  const reader = await db.pool.connect().catch((error) => {
    writer.release()
    throw error
  })
  const adapter: NonNullable<SendOptions['db']> = {
    executeSql: (text, values) => writer.query(text, values),
  }
  try {
    await writer.query('BEGIN')
    const rolledBack = await db.boss.send(queue, { marker: 'rollback' }, { db: adapter })
    expect(rolledBack).not.toBeNull()
    expect(
      (await writer.query('SELECT id FROM teamwork_test_queue.job WHERE id=$1', [rolledBack]))
        .rowCount,
    ).toBe(1)
    expect(
      (await reader.query('SELECT id FROM teamwork_test_queue.job WHERE id=$1', [rolledBack]))
        .rowCount,
    ).toBe(0)
    await writer.query('ROLLBACK')
    expect(
      (await reader.query('SELECT id FROM teamwork_test_queue.job WHERE id=$1', [rolledBack]))
        .rowCount,
    ).toBe(0)
    await writer.query('BEGIN')
    const committed = await db.boss.send(queue, { marker: 'commit' }, { db: adapter })
    expect(committed).not.toBeNull()
    expect(
      (await reader.query('SELECT id FROM teamwork_test_queue.job WHERE id=$1', [committed]))
        .rowCount,
    ).toBe(0)
    await writer.query('COMMIT')
    expect(
      (await reader.query('SELECT id FROM teamwork_test_queue.job WHERE id=$1', [committed]))
        .rowCount,
    ).toBe(1)
    const jobs = await db.boss.fetch(queue, { batchSize: 10 })
    expect(jobs.map((job) => job.id)).toEqual([committed])
    await db.boss.complete(queue, jobs[0].id)
  } finally {
    try {
      await writer.query('ROLLBACK')
    } finally {
      writer.release()
      reader.release()
    }
  }
})
