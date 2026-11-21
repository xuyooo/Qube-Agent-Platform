import { createHash } from 'node:crypto'
import type { ManagedExecution, PrepareExecutionInput } from '../../../../../internal/types/managed-execution.js'
import { ManagedExecutionSchema } from '../../../../../internal/types/managed-execution.js'
import { conflict, missing, type ExecutionPool, type ExecutionTx } from './types.js'

export interface ExecutionRecord {
  id: string
  dispatch_key: string
  session_id: string
  workspace_id: string
  owner_id: string
  owner_ref: string
  input: PrepareExecutionInput
  fingerprint: string
  fact: ManagedExecution
  runtime_seq: string
  send_committed: boolean
  cancel_requested: boolean
}
export const terminal = (fact: ManagedExecution) =>
  fact.status === 'succeeded' || fact.status === 'failed' || fact.status === 'interrupted'

export function fingerprint(input: PrepareExecutionInput): string {
  return createHash('sha256').update(JSON.stringify([
    input.dispatch_key, input.expected_runtime_instance_id, input.workspace_id,
    input.session_id ?? null, input.prompt, input.caller.actor_id, input.caller.service_id,
    input.owner.owner_id, input.owner.owner_ref,
  ])).digest('hex')
}

export async function withTx<T>(pool: ExecutionPool, work: (tx: ExecutionTx) => Promise<T>): Promise<T> {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const result = await work(client)
    await client.query('COMMIT')
    return result
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}

export async function readRecord(tx: ExecutionTx, id: string): Promise<ExecutionRecord | null> {
  const { rows } = await tx.query<ExecutionRecord>('SELECT * FROM managed_executions WHERE id=$1 FOR UPDATE', [id])
  const row = rows[0]
  if (!row) return null
  row.fact = ManagedExecutionSchema.parse(row.fact)
  return row
}

/** Execution row lock precedes Session row lock everywhere in this module. */
export async function lockSession(tx: ExecutionTx, row: ExecutionRecord) {
  const { rows } = await tx.query<{
    workspace_id: string; status: string; turn_claim: string | null;
    owner_id: string; owner_ref: string; active_execution_id: string | null;
  }>(`SELECT s.workspace_id,s.status,s.turn_claim,m.owner_id,m.owner_ref,m.active_execution_id
      FROM sessions s JOIN managed_sessions m ON m.session_id=s.id
      WHERE s.id=$1 FOR UPDATE OF s,m`, [row.session_id])
  const session = rows[0]
  if (!session || session.workspace_id !== row.workspace_id || session.owner_id !== row.owner_id || session.owner_ref !== row.owner_ref) missing()
  return session
}

export async function claim(tx: ExecutionTx, row: ExecutionRecord) {
  const session = await lockSession(tx, row)
  if (session.status !== 'active' || session.active_execution_id) conflict('session_owned')
  // Reuse 147's claim/token columns and its conditional admission, on this same
  // connection. Managed occupancy has no lease-based safety expiry. Recovery or
  // a terminal fact releases it; normal claims cannot steal an unknown execution.
  const result = await tx.query(`UPDATE sessions SET turn_claim=$2,
      turn_claim_expires_at='infinity'::timestamptz,chat_status='agent'
      WHERE id=$1 AND (turn_claim IS NULL OR turn_claim_expires_at<=now())`,
    [row.session_id, `managed:${row.id}`])
  if (result.rowCount !== 1) conflict('session_owned')
  await tx.query('UPDATE managed_sessions SET active_execution_id=$2 WHERE session_id=$1', [row.session_id, row.id])
}

export async function save(tx: ExecutionTx, row: ExecutionRecord, cause: string) {
  ManagedExecutionSchema.parse(row.fact)
  await tx.query(`UPDATE managed_executions SET fact=$2,runtime_seq=$3,
      send_committed=$4,cancel_requested=$5 WHERE id=$1`,
    [row.id, JSON.stringify(row.fact), row.runtime_seq, row.send_committed, row.cancel_requested])
  await tx.query(`INSERT INTO managed_execution_events(execution_id,seq,fact,cause)
      VALUES($1,$2,$3,$4)`, [row.id, row.fact.last_seq, JSON.stringify(row.fact), cause])
  if (terminal(row.fact)) {
    await lockSession(tx, row)
    await tx.query(`UPDATE sessions SET turn_claim=NULL,turn_claim_expires_at=NULL,chat_status='idle'
        WHERE id=$1 AND turn_claim=$2`, [row.session_id, `managed:${row.id}`])
    await tx.query(`UPDATE managed_sessions SET active_execution_id=NULL
        WHERE session_id=$1 AND active_execution_id=$2`, [row.session_id, row.id])
  }
}

export async function receipt(tx: ExecutionTx, id: string, kind: string, requestId: string, payload: object): Promise<boolean> {
  const { rows } = await tx.query<{ matches: boolean }>(`SELECT payload=$4::jsonb AS matches
      FROM managed_execution_requests WHERE execution_id=$1 AND kind=$2 AND request_id=$3`,
    [id, kind, requestId, JSON.stringify(payload)])
  if (rows[0]) {
    if (!rows[0].matches) conflict('request_conflict')
    return false
  }
  await tx.query(`INSERT INTO managed_execution_requests(execution_id,kind,request_id,payload)
      VALUES($1,$2,$3,$4)`, [id, kind, requestId, JSON.stringify(payload)])
  return true
}
