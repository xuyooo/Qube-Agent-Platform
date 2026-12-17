-- Independent domain storage. Platform identity/authorization is checked by the
-- injected application ports; no Preview backfill and no dependency on 149.
CREATE TABLE teamwork_v3_tasks (
  id text PRIMARY KEY, owner_id text NOT NULL, title text NOT NULL, brief text NOT NULL,
  acceptance jsonb NOT NULL, priority text NOT NULL DEFAULT 'normal' CHECK (priority IN ('low','normal','high','urgent')),
  coordinator_id text NOT NULL,
  status text NOT NULL CHECK (status IN ('backlog','ready','in_progress','blocked','in_review','done','cancelled')),
  version integer NOT NULL CHECK (version >= 0),
  control_intent text NOT NULL CHECK (control_intent IN ('none','pause','cancel','submit_review')),
  dispatch_epoch integer NOT NULL CHECK (dispatch_epoch >= 0),
  blocked_reason jsonb, workflow_snapshot jsonb, result_run_id text, next_run_at timestamptz,
  resources jsonb NOT NULL, created_at timestamptz NOT NULL, updated_at timestamptz NOT NULL,
  started_at timestamptz, ended_at timestamptz
);
CREATE INDEX teamwork_v3_tasks_owner_status ON teamwork_v3_tasks(owner_id,status,id);
CREATE INDEX teamwork_v3_active_coordinator ON teamwork_v3_tasks(coordinator_id)
  WHERE status IN ('ready','in_progress','blocked','in_review');
CREATE TABLE teamwork_v3_work_items (
  id text PRIMARY KEY, task_id text NOT NULL REFERENCES teamwork_v3_tasks(id),
  assignee_id text NOT NULL, title text NOT NULL, criteria jsonb NOT NULL, required boolean NOT NULL,
  status text NOT NULL CHECK (status IN ('ready','running','submitted','blocked','done','cancelled')),
  version integer NOT NULL CHECK (version >= 0), dependency_ids jsonb NOT NULL,
  result_run_id text, submission jsonb, blocked_reason jsonb, rework_reason text,
  created_at timestamptz NOT NULL, updated_at timestamptz NOT NULL, UNIQUE(task_id,id)
);
CREATE INDEX teamwork_v3_items_assignee ON teamwork_v3_work_items(task_id,assignee_id);
CREATE INDEX teamwork_v3_assignee_tasks ON teamwork_v3_work_items(assignee_id,task_id);
CREATE TABLE teamwork_v3_runs (
  id text PRIMARY KEY, task_id text NOT NULL REFERENCES teamwork_v3_tasks(id), work_item_id text,
  attempt integer NOT NULL CHECK (attempt > 0), kind text NOT NULL,
  dispatch_key text NOT NULL UNIQUE, dispatch_epoch integer NOT NULL CHECK (dispatch_epoch >= 0),
  execution_id text UNIQUE, session_id text,
  status text NOT NULL CHECK (status IN ('queued','starting','running','waiting_input','unknown','succeeded','failed','interrupted')),
  applied_exec_seq integer NOT NULL CHECK (applied_exec_seq >= 0), result jsonb, pending_resolution jsonb,
  outcome_applied_at timestamptz, failure jsonb, next_retry_at timestamptz,
  created_at timestamptz NOT NULL, started_at timestamptz, ended_at timestamptz, last_event_at timestamptz,
  UNIQUE(task_id,id), FOREIGN KEY(task_id,work_item_id) REFERENCES teamwork_v3_work_items(task_id,id),
  CHECK ((kind = 'coordinator' AND work_item_id IS NULL) OR (kind = 'member' AND work_item_id IS NOT NULL))
);
CREATE UNIQUE INDEX teamwork_v3_coordinator_active ON teamwork_v3_runs(task_id)
  WHERE work_item_id IS NULL AND status IN ('queued','starting','running','waiting_input','unknown');
CREATE UNIQUE INDEX teamwork_v3_member_active ON teamwork_v3_runs(work_item_id)
  WHERE work_item_id IS NOT NULL AND status IN ('queued','starting','running','waiting_input','unknown');
CREATE INDEX teamwork_v3_runs_task ON teamwork_v3_runs(task_id,id);
ALTER TABLE teamwork_v3_tasks ADD FOREIGN KEY(id,result_run_id) REFERENCES teamwork_v3_runs(task_id,id);
ALTER TABLE teamwork_v3_work_items ADD FOREIGN KEY(task_id,result_run_id) REFERENCES teamwork_v3_runs(task_id,id);
CREATE TABLE teamwork_v3_resources (
  id text PRIMARY KEY, version integer NOT NULL CHECK (version >= 0),
  task_id text NOT NULL REFERENCES teamwork_v3_tasks(id), workspace_id text,
  type text NOT NULL CHECK (type IN ('share','mount')), external_id text,
  state text NOT NULL CHECK (state IN ('pending','creating','ready','mutating','sealed','releasing','released','uncertain','resolved','failed','orphan')),
  operation text CHECK (operation IN ('create','mount','seal','unmount','revoke')),
  op_id text, op_attempt integer NOT NULL CHECK (op_attempt >= 0), lease_until timestamptz,
  observed_mode text NOT NULL CHECK (observed_mode IN ('read_write','read_only','absent','unknown')),
  observed_at timestamptz, replaced_by text, evidence jsonb, error text,
  created_at timestamptz NOT NULL, updated_at timestamptz NOT NULL
);
CREATE UNIQUE INDEX teamwork_v3_resource_task_slot ON teamwork_v3_resources(task_id,type)
  WHERE workspace_id IS NULL AND replaced_by IS NULL AND state <> 'orphan';
CREATE UNIQUE INDEX teamwork_v3_resource_workspace_slot ON teamwork_v3_resources(task_id,workspace_id,type)
  WHERE workspace_id IS NOT NULL AND replaced_by IS NULL AND state <> 'orphan';
CREATE TABLE teamwork_v3_commands (
  scope_key text NOT NULL, request_id text NOT NULL, payload_hash text NOT NULL,
  actor jsonb NOT NULL, status text NOT NULL CHECK (status IN ('pending','accepted','rejected')),
  response jsonb, created_at timestamptz NOT NULL, completed_at timestamptz,
  PRIMARY KEY(scope_key,request_id)
);
CREATE TABLE teamwork_v3_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  task_id text NOT NULL REFERENCES teamwork_v3_tasks(id), kind text NOT NULL,
  actor jsonb NOT NULL, payload jsonb NOT NULL, dedupe_key text NOT NULL UNIQUE, created_at timestamptz NOT NULL
);
CREATE INDEX teamwork_v3_events_task ON teamwork_v3_events(task_id,id);
CREATE TABLE teamwork_v3_sessions (
  session_id text PRIMARY KEY, task_id text NOT NULL REFERENCES teamwork_v3_tasks(id), work_item_id text,
  workspace_id text NOT NULL, role text NOT NULL CHECK (role IN ('coordinator','member')),
  current_run_id text, created_at timestamptz NOT NULL,
  FOREIGN KEY(task_id,work_item_id) REFERENCES teamwork_v3_work_items(task_id,id),
  FOREIGN KEY(task_id,current_run_id) REFERENCES teamwork_v3_runs(task_id,id)
);
CREATE INDEX teamwork_v3_sessions_task ON teamwork_v3_sessions(task_id,session_id);
CREATE TABLE teamwork_v3_artifacts (
  id text PRIMARY KEY, task_id text NOT NULL REFERENCES teamwork_v3_tasks(id), work_item_id text,
  run_id text NOT NULL, path text NOT NULL, checksum text NOT NULL CHECK (checksum ~ '^sha256:[a-f0-9]{64}$'),
  size_bytes bigint NOT NULL CHECK (size_bytes >= 0), media_type text NOT NULL, created_at timestamptz NOT NULL,
  FOREIGN KEY(task_id,work_item_id) REFERENCES teamwork_v3_work_items(task_id,id),
  FOREIGN KEY(task_id,run_id) REFERENCES teamwork_v3_runs(task_id,id)
);
CREATE INDEX teamwork_v3_artifacts_task ON teamwork_v3_artifacts(task_id,id);
CREATE TABLE teamwork_v3_inputs (
  id text PRIMARY KEY, task_id text NOT NULL REFERENCES teamwork_v3_tasks(id), actor_id text NOT NULL,
  request_id text NOT NULL, text text NOT NULL, created_at timestamptz NOT NULL, consumed_by_run_id text,
  UNIQUE(task_id,request_id), FOREIGN KEY(task_id,consumed_by_run_id) REFERENCES teamwork_v3_runs(task_id,id)
);
CREATE TABLE teamwork_v3_settings (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  lifecycle text NOT NULL CHECK (lifecycle IN ('active','draining','disabled')),
  protocol_major integer NOT NULL CHECK (protocol_major = 1), version integer NOT NULL CHECK (version >= 0),
  actor jsonb NOT NULL, updated_at timestamptz NOT NULL
);
-- A durable queue receipt makes enqueue deduplication survive pg-boss retention.
CREATE TABLE teamwork_v3_queue_receipts (
  dedupe_key text PRIMARY KEY, job jsonb NOT NULL, job_id uuid
);
