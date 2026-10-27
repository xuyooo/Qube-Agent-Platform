import type { z } from 'zod'
import { type Page, type PageQuery, PageQuerySchema, type Tx } from '../../contracts/index.js'

export type Table =
  | 'tasks'
  | 'work_items'
  | 'runs'
  | 'resources'
  | 'commands'
  | 'events'
  | 'sessions'
  | 'artifacts'
  | 'inputs'
  | 'settings'
const jsonColumns = new Set([
  'acceptance',
  'resources',
  'blocked_reason',
  'workflow_snapshot',
  'criteria',
  'dependency_ids',
  'submission',
  'result',
  'pending_resolution',
  'failure',
  'evidence',
  'actor',
  'payload',
  'response',
])
function value(key: string, input: unknown) {
  return input !== null && jsonColumns.has(key) ? JSON.stringify(input) : input
}
export function decode<T>(schema: z.ZodType<T>, row: Record<string, unknown>): T {
  const result = { ...row }
  for (const [key, input] of Object.entries(result)) {
    if (input instanceof Date) result[key] = input.toISOString()
  }
  if ('size_bytes' in result) result.size_bytes = Number(result.size_bytes)
  if ('singleton' in result) Reflect.deleteProperty(result, 'singleton')
  return schema.parse(result)
}
export async function one<T>(
  tx: Tx,
  table: Table,
  schema: z.ZodType<T>,
  where: string,
  values: unknown[],
  lock = false,
): Promise<T | null> {
  const { rows } = await tx.query(
    `SELECT * FROM teamwork_v3_${table} WHERE ${where}${lock ? ' FOR UPDATE' : ''}`,
    values,
  )
  return rows[0] ? decode(schema, rows[0]) : null
}
export async function insert(tx: Tx, table: Table, row: object, suffix = '') {
  const entries = Object.entries(row)
  return tx.query(
    `INSERT INTO teamwork_v3_${table} (${entries.map(([k]) => k).join(',')}) VALUES (${entries.map((_, i) => `$${i + 1}`).join(',')}) ${suffix}`,
    entries.map(([k, v]) => value(k, v)),
  )
}
export async function update(
  tx: Tx,
  table: Table,
  row: object,
  immutable: string[],
  where: (offset: number) => string,
  args: unknown[],
) {
  const entries = Object.entries(row).filter(([k]) => !immutable.includes(k))
  const result = await tx.query(
    `UPDATE teamwork_v3_${table} SET ${entries.map(([k], i) => `${k}=$${i + 1}`).join(',')} WHERE ${where(entries.length)}`,
    [...entries.map(([k, v]) => value(k, v)), ...args],
  )
  return result.rowCount === 1
}
export function pagination(input: PageQuery) {
  const query = PageQuerySchema.parse(input)
  const offset = query.cursor === undefined ? 0 : Number(query.cursor)
  if (!Number.isSafeInteger(offset) || offset < 0) throw new Error('Invalid page cursor')
  return { offset, limit: query.limit }
}
export async function page<T>(
  tx: Tx,
  table: Table,
  schema: z.ZodType<T>,
  where: string,
  args: unknown[],
  query: PageQuery,
  order = 'id',
): Promise<Page<T>> {
  const { offset, limit } = pagination(query)
  const count = await tx.query<{ total: string }>(
    `SELECT count(*) AS total FROM teamwork_v3_${table} WHERE ${where}`,
    args,
  )
  const { rows } = await tx.query(
    `SELECT * FROM teamwork_v3_${table} WHERE ${where} ORDER BY ${order} LIMIT $${args.length + 1} OFFSET $${args.length + 2}`,
    [...args, limit, offset],
  )
  const total = Number(count.rows[0].total)
  return {
    items: rows.map((r) => decode(schema, r)),
    total,
    next_cursor: offset + limit < total ? String(offset + limit) : null,
  }
}
/** Recover a uniqueness race without leaving the enclosing transaction aborted. */
export async function uniqueUpdate(tx: Tx, work: () => Promise<boolean>): Promise<boolean> {
  await tx.query('SAVEPOINT teamwork_unique_update')
  try {
    const result = await work()
    await tx.query('RELEASE SAVEPOINT teamwork_unique_update')
    return result
  } catch (error) {
    await tx.query('ROLLBACK TO SAVEPOINT teamwork_unique_update')
    await tx.query('RELEASE SAVEPOINT teamwork_unique_update')
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === '23505')
      return false
    throw error
  }
}
