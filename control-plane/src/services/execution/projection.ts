import {
  RuntimeExecutionFactSchema, type RuntimeExecutionFact,
} from '../../../../../internal/types/managed-execution.js'
import { save, terminal, type ExecutionRecord } from './repository.js'
import { conflict, type ExecutionTx } from './types.js'

/** Core seq includes local admission/cancel/uncertainty. Runtime seq is a
 * separate watermark; otherwise a local unknown could hide a later stop fact.
 */
export async function projectRuntime(tx: ExecutionTx, row: ExecutionRecord, raw: RuntimeExecutionFact) {
  const fact = RuntimeExecutionFactSchema.parse(raw)
  if (fact.execution_id !== row.id || fact.dispatch_key !== row.dispatch_key ||
      fact.runtime_instance_id !== row.fact.runtime_instance_id || fact.session_id !== row.session_id) {
    conflict('execution_conflict')
  }
  if (!row.send_committed) conflict('execution_conflict')
  if (terminal(row.fact) || BigInt(fact.seq) <= BigInt(row.runtime_seq)) return row.fact
  // An accepted Runtime execution cannot go back to a pre-admission state.
  if (fact.status === 'queued') conflict('execution_conflict')
  row.runtime_seq = String(fact.seq)
  const isTerminal = fact.status === 'succeeded' || fact.status === 'failed' || fact.status === 'interrupted'
  row.fact = {
    ...row.fact,
    status: row.cancel_requested && !isTerminal ? 'unknown' : fact.status,
    send_state: 'accepted',
    last_seq: row.fact.last_seq + 1,
    result: fact.result,
    failure: fact.failure ? { ...fact.failure, definitely_not_sent: false } : null,
    usage: fact.usage,
    started_at: row.fact.started_at ?? fact.started_at,
    ended_at: isTerminal ? (fact.ended_at ?? fact.last_event_at) : null,
    last_event_at: fact.last_event_at,
  }
  await save(tx, row, 'runtime_fact')
  return row.fact
}

export async function unknown(tx: ExecutionTx, row: ExecutionRecord, cause: string) {
  if (terminal(row.fact) || !row.send_committed) return row.fact
  if (row.fact.status === 'unknown') return row.fact
  row.fact = {
    ...row.fact, status: 'unknown',
    // Never erase an accepted fact or the separate irreversible send commitment.
    send_state: row.fact.send_state === 'accepted' ? 'accepted' : 'unknown',
    last_seq: row.fact.last_seq + 1, last_event_at: new Date().toISOString(),
  }
  await save(tx, row, cause)
  return row.fact
}

export async function fenced(tx: ExecutionTx, row: ExecutionRecord, cause: string) {
  if (terminal(row.fact)) return row.fact
  // A fence reporting no acceptance contradicts a previously accepted fact.
  if (BigInt(row.runtime_seq) >= 0 || row.fact.send_state === 'accepted') {
    return unknown(tx, row, 'contradictory_fence')
  }
  const now = new Date().toISOString()
  row.cancel_requested = true
  row.fact = {
    ...row.fact, status: 'interrupted', send_state: 'fenced',
    last_seq: row.fact.last_seq + 1, ended_at: now, last_event_at: now,
    failure: { code: 'execution_fenced', message: 'Execution admission has been fenced', retryable: false, definitely_not_sent: true },
  }
  await save(tx, row, cause)
  return row.fact
}
