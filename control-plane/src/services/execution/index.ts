import { randomUUID } from 'node:crypto'
import * as E from '../../../../../internal/types/managed-execution.js'
import { fenced, projectRuntime, unknown } from './projection.js'
import {
  claim, fingerprint, lockSession, readRecord, receipt, save, terminal, withTx,
  type ExecutionRecord,
} from './repository.js'
import {
  ExecutionError, conflict, missing, type ExecutionDependencies, type ExecutionSlot,
  type ExecutionTx, type Operation,
} from './types.js'

export type { ExecutionDependencies, ExecutionAuthority, ExecutionSlots, NativeExecutionResponses } from './types.js'
export { ExecutionError } from './types.js'

/** One instance per single-active CP. Construction neither connects nor starts
 * work. Host calls restoreSlots before admitting traffic, then schedules recover.
 * The injected runtime transports must have bounded network calls; no network
 * operation is made from within a database transaction.
 */
export function createExecutionService(deps: ExecutionDependencies) {
  const tx = <T>(work: (connection: ExecutionTx) => Promise<T>) => withTx(deps.pool, work)
  const slots = new Map<string, Promise<ExecutionSlot>>()
  const dispatches = new Map<string, Promise<E.ManagedExecution>>()
  const subscriptions = new Set<() => void>()
  let ready = false
  let closed = false

  function available() {
    if (closed) throw new ExecutionError({ status: 503, code: 'runtime_unavailable', message: 'Execution service is closed' })
  }
  async function authorize(db: ExecutionTx, op: Operation, owner: E.ExecutionOwner, caller?: E.ExecutionCaller) {
    available()
    if (!(await deps.authority.authorize(db, op, owner, caller))) missing()
  }
  async function workspace(db: ExecutionTx, id: string, owner: E.ExecutionOwner) {
    const result = await db.query(`SELECT id FROM workspaces WHERE id=$1 AND user_id=$2 FOR SHARE`, [id, owner.owner_id])
    if (result.rowCount !== 1) missing()
  }
  async function required(db: ExecutionTx, input: E.GetExecutionInput, op: Operation, caller?: E.ExecutionCaller) {
    await authorize(db, op, input.owner, caller)
    const row = await readRecord(db, input.execution_id)
    if (!row || row.owner_id !== input.owner.owner_id || row.owner_ref !== input.owner.owner_ref) missing()
    await workspace(db, row.workspace_id, input.owner)
    return row
  }
  function runtime(row: ExecutionRecord) {
    return deps.runtimeFor(row.workspace_id, row.input.expected_runtime_instance_id)
  }
  function target(row: ExecutionRecord): E.RuntimeTarget {
    return { dispatch_key: row.dispatch_key, expected_runtime_instance_id: row.input.expected_runtime_instance_id }
  }
  async function capabilities(input: E.PrepareExecutionInput) {
    const result = E.ManagedRuntimeCapabilitiesSchema.parse(await deps.runtimeFor(
      input.workspace_id, input.expected_runtime_instance_id,
    ).capabilities())
    if (result.runtime_instance_id !== input.expected_runtime_instance_id) {
      throw new ExecutionError({ status: 412, code: 'runtime_instance_mismatch', message: 'Runtime instance changed' })
    }
    if (!result.atomic_fence || !result.execution_lookup || !result.dispatch_deduplication || !result.targeted_interrupt) {
      throw new ExecutionError({ status: 503, code: 'capability_unavailable', message: 'Managed execution capabilities required' })
    }
  }
  function releaseSlot(id: string) {
    const slot = slots.get(id)
    slots.delete(id)
    if (slot) void slot.then((held) => held.release()).catch(deps.onBackgroundError)
  }
  function finish(fact: E.ManagedExecution) {
    if (terminal(fact)) releaseSlot(fact.id)
    return fact
  }
  async function update(id: string, work: (db: ExecutionTx, row: ExecutionRecord) => Promise<E.ManagedExecution>) {
    return finish(await tx(async (db) => {
      const row = await readRecord(db, id)
      if (!row) missing()
      return work(db, row)
    }))
  }
  async function current(input: E.GetExecutionInput, op: Operation): Promise<E.ManagedExecution> {
    return finish((await tx((db) => required(db, input, op))).fact)
  }
  async function apply(row: ExecutionRecord, fact: E.RuntimeExecutionFact) {
    return update(row.id, (db, latest) => projectRuntime(db, latest, fact))
  }
  async function uncertain(row: ExecutionRecord, cause: string) {
    return update(row.id, (db, latest) => unknown(db, latest, cause))
  }
  async function applyFence(row: ExecutionRecord, result: E.RuntimeFenceOutcome) {
    if (result.outcome === 'accepted') return apply(row, result.execution)
    if (result.outcome === 'not_authoritative') return uncertain(row, 'fence_not_authoritative')
    if (result.dispatch_key !== row.dispatch_key || result.runtime_instance_id !== row.input.expected_runtime_instance_id) {
      return uncertain(row, 'fence_identity_mismatch')
    }
    return update(row.id, (db, latest) => fenced(db, latest, 'runtime_fence'))
  }
  async function stopRuntime(row: ExecutionRecord, requestId: string): Promise<E.InterruptExecutionOutcome['outcome']> {
    try {
      // Fencing first handles a cancel that reaches Runtime before the delayed
      // dispatch. Only this authoritative tombstone proves no future admission.
      const fence = E.RuntimeFenceOutcomeSchema.parse(await runtime(row).fence(target(row)))
      const fact = await applyFence(row, fence)
      if (terminal(fact)) return fact.send_state === 'fenced' ? 'fenced' : 'ended'
      if (fence.outcome !== 'accepted') return 'unknown'
      const result = E.RuntimeInterruptOutcomeSchema.parse(await runtime(row).interrupt({
        ...target(row), execution_id: row.id, request_id: requestId,
      }))
      if ('execution' in result) {
        // A delivered acknowledgement alone cannot establish stopping. A later
        // lookup/fence or explicit ended/interrupted reply supplies that proof.
        const deliveredTerminal = result.outcome === 'delivered' &&
          (result.execution.status === 'succeeded' || result.execution.status === 'failed' || result.execution.status === 'interrupted')
        if (!deliveredTerminal) await apply(row, result.execution)
        // delivered is never stopping evidence, even if the previous fact was running.
        if (result.outcome === 'delivered') await uncertain(row, 'interrupt_delivered')
      } else {
        // A bare interrupt "fenced" lacks target/instance proof. Re-read a
        // real fence, instead of synthesizing a terminal fact from that string.
        if (result.outcome === 'fenced') {
          const verified = E.RuntimeFenceOutcomeSchema.parse(await runtime(row).fence(target(row)))
          const verifiedFact = await applyFence(row, verified)
          return terminal(verifiedFact) ? 'fenced' : 'unknown'
        }
        await uncertain(row, `interrupt_${result.outcome}`)
      }
      return result.outcome
    } catch (error) {
      await uncertain(row, 'interrupt_unavailable')
      deps.onBackgroundError(error)
      return 'unknown'
    }
  }
  async function observe(row: ExecutionRecord) {
    if (!row.send_committed || terminal(row.fact)) return row.fact
    try {
      const result = E.RuntimeLookupOutcomeSchema.parse(await runtime(row).lookup(target(row)))
      if (result.outcome === 'found') return await apply(row, result.execution)
      // 404 is not a no-send proof. An authoritative fence can safely resolve
      // a committed send that never reached Runtime; an evicted registry cannot.
      return await applyFence(row, E.RuntimeFenceOutcomeSchema.parse(await runtime(row).fence(target(row))))
    } catch (error) {
      const fact = await uncertain(row, 'lookup_unavailable')
      deps.onBackgroundError(error)
      return fact
    }
  }
  async function prepared(db: ExecutionTx, input: E.PrepareExecutionInput) {
    await authorize(db, 'prepare', input.owner, input.caller)
    await workspace(db, input.workspace_id, input.owner)
    // A transaction-scoped key lock serializes first inserts before a row exists.
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`managed-key:${input.dispatch_key}`])
    const { rows } = await db.query<{ id: string }>('SELECT id FROM managed_executions WHERE dispatch_key=$1', [input.dispatch_key])
    if (!rows[0]) return null
    const row = await readRecord(db, rows[0].id)
    if (!row || row.owner_id !== input.owner.owner_id || row.owner_ref !== input.owner.owner_ref) missing()
    if (row.fingerprint !== fingerprint(input)) conflict('dispatch_conflict')
    return E.PreparedExecutionSchema.parse(row.fact)
  }

  const port: E.ExecutionPort = {
    async prepare(raw) {
      const input = E.PrepareExecutionInputSchema.parse(raw)
      const old = await tx((db) => prepared(db, input))
      if (old) return old
      await capabilities(input)
      return tx(async (db) => {
        const replay = await prepared(db, input)
        if (replay) return replay
        const sessionId = input.session_id ?? randomUUID()
        // Explicit IDs may create NEW sessions, but must never take an ordinary
        // existing session, even an idle one. ON CONFLICT does not change its owner.
        const inserted = await db.query(`INSERT INTO sessions(id,workspace_id,caller_user_id,source)
            VALUES($1,$2,$3,'managed_execution') ON CONFLICT(id) DO NOTHING RETURNING id`,
          [sessionId, input.workspace_id, input.caller.actor_id])
        if (inserted.rowCount === 1) {
          await db.query(`INSERT INTO managed_sessions(session_id,workspace_id,owner_id,owner_ref)
              VALUES($1,$2,$3,$4)`, [sessionId, input.workspace_id, input.owner.owner_id, input.owner.owner_ref])
        }
        const { rows } = await db.query<{ workspace_id: string; owner_id: string; owner_ref: string; status: string }>(
          `SELECT s.workspace_id,s.status,m.owner_id,m.owner_ref FROM sessions s
           LEFT JOIN managed_sessions m ON m.session_id=s.id WHERE s.id=$1 FOR UPDATE OF s`, [sessionId])
        const session = rows[0]
        if (!session || session.status !== 'active' || session.workspace_id !== input.workspace_id ||
            session.owner_id !== input.owner.owner_id || session.owner_ref !== input.owner.owner_ref) conflict('session_owned')
        const fact = E.PreparedExecutionSchema.parse({
          id: randomUUID(), dispatch_key: input.dispatch_key, workspace_id: input.workspace_id,
          runtime_instance_id: input.expected_runtime_instance_id, session_id: sessionId, owner: input.owner,
          status: 'queued', send_state: 'not_sent', last_seq: 0,
          failure: null, resolution: null, result: null, usage: null,
          created_at: new Date().toISOString(), started_at: null, ended_at: null, last_event_at: null,
        })
        await db.query(`INSERT INTO managed_executions(id,dispatch_key,session_id,workspace_id,owner_id,owner_ref,input,fingerprint,fact)
            VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
          [fact.id, fact.dispatch_key, sessionId, fact.workspace_id, input.owner.owner_id, input.owner.owner_ref,
            JSON.stringify(input), fingerprint(input), JSON.stringify(fact)])
        await db.query(`INSERT INTO managed_execution_events(execution_id,seq,fact,cause) VALUES($1,0,$2,'prepared')`,
          [fact.id, JSON.stringify(fact)])
        return fact
      })
    },

    async dispatch(raw) {
      const input = E.DispatchExecutionInputSchema.parse(raw)
      const inspect = async (db: ExecutionTx) => {
        const row = await required(db, input, 'dispatch', input.caller)
        if (row.fingerprint !== fingerprint(input)) conflict('dispatch_conflict')
        if (row.fact.send_state === 'fenced') conflict('execution_conflict')
        return row
      }
      const row = await tx(inspect)
      if (row.send_committed || terminal(row.fact)) return finish(row.fact)
      if (!ready) throw new ExecutionError({ status: 503, code: 'runtime_unavailable', message: 'Restore execution slots before admission' })
      const existingDispatch = dispatches.get(row.id)
      if (existingDispatch) {
        await existingDispatch
        return current(input, 'dispatch')
      }
      // Only one in-process attempt owns the transient capacity reservation.
      // Without this, a losing duplicate's pre-admission error could release
      // the slot while the winning duplicate commits its durable claim.
      const send = async () => {
        await capabilities(row.input)
        let held = slots.get(row.id)
        if (!held) {
          held = deps.slots.acquire(row.fact)
          slots.set(row.id, held)
        }
        try {
          await held
          await capabilities(row.input)
          const admitted = await tx(async (db) => {
            const latest = await inspect(db)
            if (latest.send_committed || terminal(latest.fact)) return null
            if (latest.cancel_requested) conflict('execution_conflict')
            await claim(db, latest)
            latest.send_committed = true
            latest.fact = { ...latest.fact, status: 'starting', send_state: 'sending',
              last_seq: latest.fact.last_seq + 1, last_event_at: new Date().toISOString() }
            await save(db, latest, 'send_committed')
            return latest
          })
          if (!admitted) return current(input, 'dispatch')
          // The immutable commitment is never rolled back after this point, even
          // if CP dies before the network call or Runtime loses the acknowledgement.
          const beforeSend = await tx((db) => required(db, input, 'dispatch', input.caller))
          if (!terminal(beforeSend.fact) && !beforeSend.cancel_requested) {
            try {
              // Supply the prepared Session only to the independent Runtime wire.
              // The stored original input/fingerprint keeps session omitted.
              const result = await runtime(admitted).dispatch(E.RuntimeDispatchInputSchema.parse({
                ...admitted.input, execution_id: admitted.id, session_id: admitted.session_id,
              }))
              await apply(admitted, result)
            } catch (error) {
              await uncertain(admitted, 'dispatch_unavailable')
              deps.onBackgroundError(error)
            }
          }
          return current(input, 'dispatch')
        } catch (error) {
          // A failed COMMIT acknowledgement is ambiguous: inspect durable state.
          // If even that read fails, retain capacity until recovery can decide.
          const latest = await tx((db) => readRecord(db, row.id)).catch(() => null)
          if (latest && (!latest.send_committed || terminal(latest.fact))) releaseSlot(row.id)
          throw error
        }
      }
      const sending = send()
      dispatches.set(row.id, sending)
      try {
        await sending
        return await current(input, 'dispatch')
      } finally {
        dispatches.delete(row.id)
      }
    },

    async get(raw) {
      const input = E.GetExecutionInputSchema.parse(raw)
      const row = await tx(async (db) => {
        await authorize(db, 'get', input.owner)
        const found = await readRecord(db, input.execution_id)
        if (!found) return null
        if (found.owner_id !== input.owner.owner_id || found.owner_ref !== input.owner.owner_ref) missing()
        await workspace(db, found.workspace_id, input.owner)
        return found
      })
      if (!row) return null
      const observed = await observe(row)
      if (row.cancel_requested && !terminal(observed)) await stopRuntime(row, `recovery:${row.id}`)
      return current(input, 'get')
    },

    async interrupt(raw) {
      const input = E.InterruptExecutionInputSchema.parse(raw)
      const row = await tx(async (db) => {
        const latest = await required(db, input, 'interrupt')
        if (latest.dispatch_key !== input.dispatch_key || latest.input.expected_runtime_instance_id !== input.expected_runtime_instance_id) {
          conflict('execution_conflict')
        }
        await receipt(db, latest.id, 'interrupt', input.request_id, input)
        if (terminal(latest.fact)) return latest
        if (latest.cancel_requested) return latest
        latest.cancel_requested = true
        if (!latest.send_committed) await fenced(db, latest, 'cancel_before_send')
        else {
          // Persist the cancellation latch even if already unknown.
          if (latest.fact.status === 'unknown') {
            latest.fact = { ...latest.fact, last_seq: latest.fact.last_seq + 1, last_event_at: new Date().toISOString() }
            await save(db, latest, 'cancel_requested')
          } else await unknown(db, latest, 'cancel_requested')
        }
        return latest
      })
      if (terminal(row.fact)) return { outcome: row.fact.send_state === 'fenced' ? 'fenced' : 'ended', execution: finish(row.fact) }
      const outcome = await stopRuntime(row, input.request_id)
      const execution = await current(input, 'interrupt')
      return {
        outcome: terminal(execution)
          ? (execution.send_state === 'fenced' ? 'fenced' : execution.status === 'interrupted' ? 'interrupted' : 'ended')
          : (outcome === 'delivered' || outcome === 'execution_mismatch' ? outcome : 'unknown'),
        execution,
      }
    },

    async resolve(raw) {
      const input = E.ResolveExecutionInputSchema.parse(raw)
      const inspect = async (db: ExecutionTx) => {
        const row = await required(db, input, 'resolve')
        if (!(await deps.authority.authorizeResolution(db, input))) missing()
        if (row.fact.resolution) {
          // Receipt comparison includes expected_seq and every evidence field.
          if (row.fact.resolution.request_id !== input.resolution.request_id) conflict('request_conflict')
          await receipt(db, row.id, 'resolve', input.resolution.request_id, input)
          return row
        }
        if (row.fact.status !== 'unknown' || row.fact.last_seq !== input.expected_seq) conflict('execution_conflict')
        return row
      }
      const row = await tx(inspect)
      if (row.fact.resolution) return finish(row.fact)
      if (!(await deps.verifyResolution(row.fact, input))) conflict('execution_conflict')
      return finish(await tx(async (db) => {
        const latest = await inspect(db)
        if (latest.fact.resolution) return latest.fact
        await receipt(db, latest.id, 'resolve', input.resolution.request_id, input)
        const now = new Date().toISOString()
        latest.fact = { ...latest.fact, status: input.resolution.outcome, resolution: input.resolution,
          last_seq: latest.fact.last_seq + 1, ended_at: now, last_event_at: now }
        await save(db, latest, 'manual_resolution')
        return latest.fact
      }))
    },

    async respond(raw) {
      const input = E.RespondExecutionInputSchema.parse(raw)
      const inspect = async (db: ExecutionTx) => {
        const row = await required(db, input, 'respond')
        const session = await lockSession(db, row)
        if (row.session_id !== input.session_id || session.active_execution_id !== row.id ||
            session.turn_claim !== `managed:${row.id}` || terminal(row.fact) || row.cancel_requested) conflict('execution_conflict')
        const { rows } = await db.query<{ matches: boolean }>(`SELECT payload=$3::jsonb AS matches
            FROM managed_execution_requests WHERE execution_id=$1 AND kind='respond' AND request_id=$2`,
          [row.id, input.response_id, JSON.stringify(input)])
        if (rows[0] && !rows[0].matches) conflict('request_conflict')
        return { row, replay: !!rows[0] }
      }
      const initial = await tx(inspect)
      if (initial.replay) return initial.row.fact
      if (initial.row.fact.status !== 'waiting_input' ||
          !(await deps.responses.isPending(initial.row.fact, input.request_id))) conflict('execution_conflict')
      const admitted = await tx(async (db) => {
        const state = await inspect(db)
        if (state.replay) return null
        if (state.row.fact.status !== 'waiting_input' || state.row.fact.last_seq !== initial.row.fact.last_seq) conflict('execution_conflict')
        const inserted = await db.query(`INSERT INTO managed_execution_questions(execution_id,request_id,runtime_seq,response_id)
            VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING request_id`,
          [state.row.id, input.request_id, state.row.runtime_seq, input.response_id])
        if (inserted.rowCount !== 1) conflict('request_conflict')
        await receipt(db, state.row.id, 'respond', input.response_id, input)
        // Durable at-most-once answer commitment. A crash before the transport
        // or a lost ACK must not look like an unanswered, safely retryable request.
        await unknown(db, state.row, 'response_committed')
        return state.row
      })
      if (admitted) {
        try {
          await deps.responses.respond(admitted.fact, input)
          await tx(async (db) => {
            await db.query(`UPDATE managed_execution_questions SET answered_at=now()
                WHERE execution_id=$1 AND request_id=$2 AND response_id=$3`, [admitted.id, input.request_id, input.response_id])
          })
        } catch (error) {
          await uncertain(admitted, 'response_unavailable')
          deps.onBackgroundError(error)
        }
        // Only Runtime facts can change waiting_input to running or terminal.
        await observe(admitted)
      }
      return current(input, 'respond')
    },

    async subscribe(raw, listener) {
      const input = E.ExecutionSubscriptionInputSchema.parse(raw)
      await tx((db) => required(db, input, 'subscribe'))
      let after = input.after_seq
      let stopped = false
      let timer: ReturnType<typeof setTimeout> | undefined
      const stop = () => {
        stopped = true
        if (timer) clearTimeout(timer)
        subscriptions.delete(stop)
      }
      const poll = async () => {
        try {
          const facts = await tx(async (db) => {
            await required(db, input, 'subscribe')
            const { rows } = await db.query<{ fact: E.ManagedExecution }>(`SELECT fact FROM managed_execution_events
                WHERE execution_id=$1 AND seq>$2 ORDER BY seq LIMIT 100`, [input.execution_id, after])
            return rows.map((row) => E.ManagedExecutionSchema.parse(row.fact))
          })
          for (const fact of facts) {
            if (stopped) return
            listener(fact)
            after = fact.last_seq
            if (terminal(fact)) { stop(); return }
          }
        } catch (error) {
          // Revocation terminates a subscription before any further disclosure.
          if (error instanceof ExecutionError && error.detail.status === 404) stop()
          deps.onBackgroundError(error)
        }
        if (!stopped) { timer = setTimeout(() => { void poll() }, 1000); timer.unref?.() }
      }
      subscriptions.add(stop)
      void poll()
      return stop
    },
  }

  return {
    port,
    /** Startup barrier: account durable in-flight executions in the Host gate.
     * Unknown retains capacity. A crash never turns a committed send into retry.
     */
    async restoreSlots(): Promise<void> {
      available()
      if (ready) return
      const facts = await tx(async (db) => {
        const { rows } = await db.query<ExecutionRecord>(`SELECT * FROM managed_executions
            WHERE send_committed AND fact->>'status' NOT IN ('succeeded','failed','interrupted')
            ORDER BY id FOR UPDATE`)
        for (const row of rows) {
          const session = await lockSession(db, row)
          if (session.active_execution_id !== row.id || session.turn_claim !== `managed:${row.id}`) {
            conflict('session_owned')
          }
          // Renew only our own token; never adopt/steal another turn on recovery.
          await db.query(`UPDATE sessions SET turn_claim_expires_at='infinity'::timestamptz
              WHERE id=$1 AND turn_claim=$2`, [row.session_id, `managed:${row.id}`])
        }
        return rows.map((row) => E.ManagedExecutionSchema.parse(row.fact))
      })
      for (const fact of facts) {
        if (!slots.has(fact.id)) slots.set(fact.id, Promise.resolve(deps.slots.restore(fact)))
      }
      ready = true
    },
    /** Trusted Host recovery worker; bounded keyset page, no dispatch retry.
     * It can finish safety reconciliation after user permission is revoked;
     * public reads still reauthorize before exposing any result.
     */
    async recover(afterId: string | null = null): Promise<string | null> {
      available()
      if (!ready) throw new Error('restoreSlots must precede recovery')
      // Reconcile reservations retained after an ambiguous COMMIT/DB outage.
      // Never release the reservation owned by an in-progress local sender.
      const reservations = [...slots.keys()].filter((id) => !dispatches.has(id))
      if (reservations.length) {
        const settled = await tx(async (db) => (await db.query<ExecutionRecord>(
          'SELECT * FROM managed_executions WHERE id=ANY($1::text[])', [reservations],
        )).rows)
        for (const row of settled) {
          if (!dispatches.has(row.id) && (!row.send_committed || terminal(row.fact))) releaseSlot(row.id)
        }
      }
      const rows = await tx(async (db) => (await db.query<ExecutionRecord>(`SELECT * FROM managed_executions
          WHERE send_committed AND fact->>'status' NOT IN ('succeeded','failed','interrupted')
          AND ($1::text IS NULL OR id>$1) ORDER BY id LIMIT 100`, [afterId])).rows)
      for (const row of rows) {
        if (row.cancel_requested) await stopRuntime(row, `recovery:${row.id}`)
        else await observe(row)
      }
      return rows.length === 100 ? rows[rows.length - 1].id : null
    },
    /** Host must drain in-flight calls first. Closing subscriptions does not stop
     * Runtime or release durable/in-process running claims. Discard this service
     * with the Host turn gate after shutdown; do not hot-replace it while active.
     */
    close() {
      closed = true
      for (const stop of subscriptions) stop()
    },
  }
}
