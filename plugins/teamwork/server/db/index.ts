import type { Pool } from 'pg'
import * as C from '../../contracts/index.js'
import type { Repos } from '../ports.js'
import { getDetail, listTasks } from './queries.js'
import { decode, insert, one, page, uniqueUpdate, update } from './sql.js'
import { createWithTx } from './tx.js'
import { workItems } from './work-items.js'

export { createQueue, RECONCILE_QUEUE } from './queue.js'
export { createWithTx } from './tx.js'

export function createRepos(pool: Pick<Pool, 'connect'>): Repos {
  return {
    withTx: createWithTx(pool),
    ...workItems,
    getTask: (tx, id, owner, lock) =>
      one(tx, 'tasks', C.TaskSchema, 'id=$1 AND owner_id=$2', [id, owner], lock),
    async insertTask(tx, row) {
      await insert(tx, 'tasks', C.TaskSchema.parse(row))
    },
    async saveTask(tx, task, expected) {
      const row = C.TaskSchema.parse(task)
      if (row.version !== expected + 1) return false
      return update(
        tx,
        'tasks',
        row,
        ['id', 'owner_id', 'created_at'],
        (n) => `id=$${n + 1} AND owner_id=$${n + 2} AND version=$${n + 3}`,
        [row.id, row.owner_id, expected],
      )
    },
    getDetail,
    listTasks,
    getCommand: (tx, scope, request) =>
      one(tx, 'commands', C.CommandRecordSchema, 'scope_key=$1 AND request_id=$2', [
        scope,
        request,
      ]),
    async claimCommand(tx, row) {
      const result = await insert(
        tx,
        'commands',
        C.CommandRecordSchema.parse(row),
        'ON CONFLICT DO NOTHING',
      )
      return result.rowCount === 1
    },
    async saveCommand(tx, command) {
      const row = C.CommandRecordSchema.parse(command)
      const saved = await update(
        tx,
        'commands',
        row,
        ['scope_key', 'request_id', 'payload_hash', 'actor', 'created_at'],
        (n) =>
          `scope_key=$${n + 1} AND request_id=$${n + 2} AND payload_hash=$${n + 3} AND actor=$${n + 4}::jsonb AND (status='pending' OR (status=$${n + 5} AND response IS NOT DISTINCT FROM $${n + 6}::jsonb))`,
        [
          row.scope_key,
          row.request_id,
          row.payload_hash,
          JSON.stringify(row.actor),
          row.status,
          row.response === null ? null : JSON.stringify(row.response),
        ],
      )
      if (!saved) throw new Error('Command not claimed or immutable response conflict')
    },
    async appendEvent(tx, input) {
      const { id: _id, ...row } = C.EventSchema.parse({ ...input, id: '0' })
      // Board invalidations resume by owner-wide id. Allocate under the owner
      // lock before INSERT so a later visible id cannot overtake an open commit.
      const {
        rows: [task],
      } = await tx.query<{ owner_id: string }>(
        'SELECT owner_id FROM teamwork_v3_tasks WHERE id=$1 FOR UPDATE',
        [row.task_id],
      )
      if (!task) throw new Error('Event task not found')
      await tx.query(
        "SELECT pg_advisory_xact_lock(hashtextextended('teamwork:events:' || $1, 0))",
        [task.owner_id],
      )
      const result = await insert(
        tx,
        'events',
        row,
        'ON CONFLICT (dedupe_key) DO NOTHING RETURNING *',
      )
      if (result.rows[0]) return decode(C.EventSchema, result.rows[0])
      const old = await one(tx, 'events', C.EventSchema, 'dedupe_key=$1', [row.dedupe_key])
      if (!old || old.task_id !== row.task_id) throw new Error('Event idempotency conflict')
      return old
    },
    events: (tx, task, query) => page(tx, 'events', C.EventSchema, 'task_id=$1', [task], query),
    getRun: (tx, id) => one(tx, 'runs', C.RunSchema, 'id=$1', [id]),
    async insertRun(tx, input) {
      const result = await insert(tx, 'runs', C.RunSchema.parse(input), 'ON CONFLICT DO NOTHING')
      return result.rowCount === 1
    },
    async saveRun(tx, input, seq) {
      const row = C.RunSchema.parse(input)
      if (row.applied_exec_seq < seq) return false
      return uniqueUpdate(tx, () =>
        update(
          tx,
          'runs',
          row,
          [
            'id',
            'task_id',
            'work_item_id',
            'kind',
            'dispatch_key',
            'dispatch_epoch',
            'attempt',
            'created_at',
          ],
          (n) =>
            `id=$${n + 1} AND task_id=$${n + 2} AND work_item_id IS NOT DISTINCT FROM $${n + 3} AND dispatch_key=$${n + 4} AND applied_exec_seq=$${n + 5} AND (status NOT IN ('succeeded','failed','interrupted') OR status=$${n + 6}) AND (execution_id IS NULL OR execution_id IS NOT DISTINCT FROM $${n + 7}) AND (outcome_applied_at IS NULL OR outcome_applied_at IS NOT DISTINCT FROM $${n + 8}::timestamptz)`,
          [
            row.id,
            row.task_id,
            row.work_item_id,
            row.dispatch_key,
            seq,
            row.status,
            row.execution_id,
            row.outcome_applied_at,
          ],
        ),
      )
    },
    runs: (tx, task, query) => page(tx, 'runs', C.RunSchema, 'task_id=$1', [task], query),
    async activeRuns(tx, task) {
      const { rows } = await tx.query(
        "SELECT * FROM teamwork_v3_runs WHERE task_id=$1 AND status IN ('queued','starting','running','waiting_input','unknown') ORDER BY id",
        [task],
      )
      return rows.map((r) => decode(C.RunSchema, r))
    },
    async resources(tx, task) {
      const { rows } = await tx.query(
        'SELECT * FROM teamwork_v3_resources WHERE task_id=$1 ORDER BY id',
        [task],
      )
      return rows.map((r) => decode(C.ResourceSchema, r))
    },
    async insertResource(tx, row) {
      await insert(tx, 'resources', C.ResourceSchema.parse(row))
    },
    async saveResource(tx, input, op, version) {
      const row = C.ResourceSchema.parse(input)
      if (row.version !== version + 1) return false
      return uniqueUpdate(tx, () =>
        update(
          tx,
          'resources',
          row,
          ['id', 'task_id', 'workspace_id', 'type', 'created_at'],
          (n) =>
            `id=$${n + 1} AND task_id=$${n + 2} AND version=$${n + 3} AND op_id IS NOT DISTINCT FROM $${n + 4}`,
          [row.id, row.task_id, version, op],
        ),
      )
    },
    sessions: (tx, task, query) =>
      page(tx, 'sessions', C.SessionBindingSchema, 'task_id=$1', [task], query, 'session_id'),
    getSession: (tx, id) => one(tx, 'sessions', C.SessionBindingSchema, 'session_id=$1', [id]),
    async bindSession(tx, input) {
      const row = C.SessionBindingSchema.parse(input)
      const result = await insert(
        tx,
        'sessions',
        row,
        'ON CONFLICT (session_id) DO UPDATE SET current_run_id=EXCLUDED.current_run_id WHERE teamwork_v3_sessions.task_id=EXCLUDED.task_id AND teamwork_v3_sessions.work_item_id IS NOT DISTINCT FROM EXCLUDED.work_item_id AND teamwork_v3_sessions.workspace_id=EXCLUDED.workspace_id AND teamwork_v3_sessions.role=EXCLUDED.role',
      )
      if (!result.rowCount) throw new Error('Session binding identity conflict')
    },
    artifacts: (tx, task, query) =>
      page(tx, 'artifacts', C.ArtifactSchema, 'task_id=$1', [task], query),
    async insertArtifact(tx, row) {
      await insert(tx, 'artifacts', C.ArtifactSchema.parse(row))
    },
    async insertInput(tx, row) {
      await insert(tx, 'inputs', C.InputRecordSchema.parse(row))
    },
    async pendingInputs(tx, task) {
      const { rows } = await tx.query(
        'SELECT * FROM teamwork_v3_inputs WHERE task_id=$1 AND consumed_by_run_id IS NULL ORDER BY created_at,id',
        [task],
      )
      return rows.map((r) => decode(C.InputRecordSchema, r))
    },
    async consumeInputs(tx, task, ids, run) {
      if (!(await one(tx, 'runs', C.RunSchema, 'task_id=$1 AND id=$2', [task, run])))
        throw new Error('Input run does not belong to task')
      await tx.query(
        'UPDATE teamwork_v3_inputs SET consumed_by_run_id=$3 WHERE task_id=$1 AND id=ANY($2::text[]) AND consumed_by_run_id IS NULL',
        [task, ids, run],
      )
    },
    async isHostEnabled(tx) {
      const { rows } = await tx.query<{ enabled: boolean }>(
        "SELECT enabled FROM public.plugins WHERE id = 'teamwork'",
      )
      return rows[0]?.enabled === true
    },
    async getSettings(tx, lock) {
      await tx.query(
        `INSERT INTO teamwork_v3_settings(singleton,lifecycle,protocol_major,version,actor,updated_at) VALUES(true,'active',1,0,'{"id":"system","kind":"system"}',now()) ON CONFLICT DO NOTHING`,
      )
      const row = await one(tx, 'settings', C.PluginSettingsSchema, 'singleton=true', [], lock)
      if (!row) throw new Error('Settings row missing')
      return row
    },
    async saveSettings(tx, input, version) {
      if (input.version !== version + 1) return false
      return update(
        tx,
        'settings',
        C.PluginSettingsSchema.parse(input),
        [],
        (n) => `singleton=true AND version=$${n + 1}`,
        [version],
      )
    },
    async unsettledTasks(tx, query) {
      const result = await page(
        tx,
        'tasks',
        C.TaskSchema,
        `(
          status NOT IN ('done', 'cancelled')
          AND (status <> 'backlog' OR control_intent = 'cancel')
        ) OR EXISTS (
          SELECT 1 FROM teamwork_v3_runs AS run
          WHERE run.task_id = teamwork_v3_tasks.id AND (
            run.status IN ('queued', 'starting', 'running', 'waiting_input', 'unknown')
            OR run.pending_resolution IS NOT NULL
            OR (run.status IN ('succeeded', 'failed', 'interrupted') AND run.outcome_applied_at IS NULL)
          )
        ) OR EXISTS (
          SELECT 1 FROM teamwork_v3_resources AS resource
          WHERE resource.task_id = teamwork_v3_tasks.id AND (
            resource.lease_until IS NULL AND resource.error IS NULL AND (
              (
                resource.state = 'released' AND resource.operation = 'revoke'
                AND resource.external_id IS NOT NULL AND resource.observed_mode = 'absent'
                AND resource.observed_at IS NOT NULL AND EXISTS (
                  SELECT 1 FROM teamwork_v3_commands AS confirmation
                  WHERE confirmation.scope_key = 'teamwork:resource:' || resource.id
                    AND confirmation.request_id = 'confirmed:' || resource.op_id
                    AND confirmation.status = 'accepted'
                    AND confirmation.response->>'outcome' = 'confirmed'
                    AND confirmation.response #>> '{observation,mode}' = 'absent'
                    AND confirmation.response #>> '{observation,external_id}' = resource.external_id
                )
              ) OR (
                resource.state = 'released' AND resource.external_id IS NULL
                AND resource.observed_mode IN ('unknown', 'absent') AND (
                  (resource.operation IS NULL AND resource.op_id IS NULL AND resource.op_attempt = 0)
                  OR (
                    resource.operation = 'create' AND resource.op_attempt > 0 AND EXISTS (
                      SELECT 1 FROM teamwork_v3_commands AS stopped
                      WHERE stopped.scope_key = 'teamwork:resource:' || resource.id
                        AND stopped.request_id = 'not-sent:' || resource.op_id
                        AND stopped.status = 'accepted'
                    ) AND NOT EXISTS (
                      SELECT 1 FROM teamwork_v3_commands AS sent
                      WHERE sent.scope_key = 'teamwork:resource:' || resource.id
                        AND sent.request_id = 'sent:' || resource.op_id
                    )
                  )
                )
              ) OR (
                teamwork_v3_tasks.status = 'done'
                AND resource.state = 'sealed' AND resource.operation = 'seal'
                AND resource.external_id IS NOT NULL AND resource.observed_mode = 'read_only'
                AND resource.observed_at IS NOT NULL AND EXISTS (
                  SELECT 1 FROM teamwork_v3_commands AS snapshot
                  WHERE snapshot.scope_key = 'teamwork:resource:' || resource.id
                    AND snapshot.request_id = 'snapshot:' || resource.op_id
                    AND snapshot.status = 'accepted'
                    AND snapshot.response #>> '{input,operation,external_id}' = resource.external_id
                    AND snapshot.response #>> '{input,submission,run_id}' = teamwork_v3_tasks.result_run_id
                    AND snapshot.response->>'source' = 'afs-evidence-v1'
                    AND snapshot.response->>'snapshot_id' <> ''
                )
              )
            )
          ) IS NOT TRUE
        )`,
        [],
        query,
      )
      return { ...result, items: result.items.map(({ id, owner_id }) => ({ id, owner_id })) }
    },
  }
}
