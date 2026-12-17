import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import pg from 'pg'
import { PgBoss } from 'pg-boss'
import { runMigrations } from '../../src/services/db/migrations.js'

export const migrationsDirectory = fileURLToPath(new URL('../../migrations/', import.meta.url))

function codeOf(error: unknown): string {
  return typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof error.code === 'string'
    ? error.code
    : 'NO_SQLSTATE'
}

/** Input identifies an administrative database on a disposable test server.
 * It is never the application test database and is never dropped or migrated.
 */
export async function createTestDatabase(connectionString: string) {
  let source: URL
  try {
    source = new URL(connectionString)
  } catch {
    throw new Error('TEST_DATABASE_URL must be a PostgreSQL URL (value redacted)')
  }
  if (
    !['postgres:', 'postgresql:'].includes(source.protocol) ||
    source.pathname.length < 2 ||
    !source.hostname ||
    !source.username ||
    !source.password
  ) {
    throw new Error(
      'TEST_DATABASE_URL must include host, user, password and administrative database; PG* environment defaults are not accepted',
    )
  }
  // libpq URI parameters can override pathname and silently connect to another DB.
  // Use ordinary credentials/host/port/path plus TLS options; reject routing overrides.
  for (const key of source.searchParams.keys()) {
    if (!['sslmode', 'sslrootcert', 'sslcert', 'sslkey'].includes(key))
      throw new Error('TEST_DATABASE_URL query parameters may only configure TLS')
  }
  // pg otherwise consults PGPORT/PGSSLMODE. Freeze defaults from this one URL.
  if (!source.port) source.port = '5432'
  if (!source.searchParams.has('sslmode')) source.searchParams.set('sslmode', 'disable')
  const name = `qap_teamwork_${randomUUID().replaceAll('-', '')}`
  const target = new URL(source)
  target.pathname = `/${name}`
  const admin = new pg.Client({
    connectionString: source.toString(),
    connectionTimeoutMillis: 10_000,
    options: '-c application_name=qap_teamwork_test_admin',
  })
  const pool = new pg.Pool({
    connectionString: target.toString(),
    max: 8,
    connectionTimeoutMillis: 10_000,
    options: '-c application_name=qap_teamwork_test',
  })
  const backgroundErrors: string[] = []
  admin.on('error', (error) => backgroundErrors.push(codeOf(error)))
  pool.on('error', (error) => backgroundErrors.push(codeOf(error)))
  const boss = new PgBoss({
    db: { executeSql: (text, values) => pool.query(text, values) },
    schema: 'teamwork_test_queue',
    supervise: false,
    schedule: false,
  })
  boss.on('error', (error) => backgroundErrors.push(codeOf(error)))
  let created = false
  let databaseOid: number | undefined
  let closed = false
  async function close() {
    if (closed) return
    closed = true
    const failures: string[] = []
    try {
      await boss.stop({ graceful: false })
    } catch (error) {
      failures.push(`boss stop ${codeOf(error)}`)
    }
    try {
      await pool.end()
    } catch (error) {
      failures.push(`pool end ${codeOf(error)}`)
    }
    try {
      if (created) {
        const { rows } = await admin.query<{ oid: number; owned: boolean }>(
          'SELECT oid, datdba = (SELECT oid FROM pg_roles WHERE rolname = current_user) AS owned FROM pg_database WHERE datname = $1',
          [name],
        )
        if (
          !/^qap_teamwork_[a-f0-9]{32}$/.test(name) ||
          !databaseOid ||
          rows[0]?.oid !== databaseOid ||
          !rows[0]?.owned
        ) {
          throw new Error('Database identity changed; refusing cleanup')
        }
        await admin.query(`DROP DATABASE "${name}"`)
      }
    } catch {
      failures.push(
        `cleanup refused or failed; inspect only generated database ${name} (OID ${databaseOid ?? 'unrecorded'})`,
      )
    } finally {
      await admin.end()
    }
    if (failures.length) throw new Error(failures.join('; '))
    if (backgroundErrors.length)
      throw new Error(`PostgreSQL background errors: ${backgroundErrors.join(', ')}`)
  }
  try {
    await admin.connect()
    const version = await admin.query<{ server_version_num: string }>('SHOW server_version_num')
    const serverVersion = Number(version.rows[0].server_version_num)
    if (serverVersion < 130000) throw new Error('PostgreSQL 13+ required by pg-boss 12.18.1')
    await admin.query(`CREATE DATABASE "${name}" TEMPLATE template0`)
    created = true
    const identity = await admin.query<{ oid: number }>(
      'SELECT oid FROM pg_database WHERE datname = $1',
      [name],
    )
    databaseOid = identity.rows[0].oid
    const client = await pool.connect()
    try {
      const current = await client.query<{ name: string }>('SELECT current_database() AS name')
      if (current.rows[0].name !== name) throw new Error('Test database routing mismatch')
      await runMigrations(client, migrationsDirectory)
    } finally {
      client.release()
    }
    await boss.start()
    console.log(`[teamwork-test] database=${name} oid=${databaseOid} PostgreSQL=${serverVersion}`)
    return { name, databaseOid, serverVersion, pool, boss, close }
  } catch (error) {
    let cleanup = ''
    try {
      await close()
    } catch (failure) {
      cleanup = failure instanceof Error ? failure.message : 'cleanup failed'
    }
    // Deliberately do not attach a driver error/URL as cause: test reporters print it.
    throw new Error(
      `Teamwork database setup failed (${codeOf(error)}). Require PostgreSQL 13+, CREATEDB and pgcrypto permission. ${cleanup}`,
    )
  }
}

export type TestDatabase = Awaited<ReturnType<typeof createTestDatabase>>
