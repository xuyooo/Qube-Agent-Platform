-- Core execution identity, independent of orchestration/domain tables.
-- Applied by the existing migration loader, before 150_teamwork_domain.sql.
-- Historical identities survive deletion of the workspace and its ordinary session rows.
-- Core checks live ownership during admission. Active tasks block workspace teardown.
CREATE TABLE public.managed_sessions (
    session_id text PRIMARY KEY,
    workspace_id text NOT NULL,
    owner_id text NOT NULL,
    owner_ref text NOT NULL,
    turn_owner text NOT NULL DEFAULT 'orchestrator' CHECK (turn_owner = 'orchestrator'),
    active_execution_id text UNIQUE,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.managed_executions (
    id text PRIMARY KEY,
    dispatch_key text NOT NULL UNIQUE,
    session_id text NOT NULL REFERENCES public.managed_sessions(session_id),
    workspace_id text NOT NULL,
    owner_id text NOT NULL,
    owner_ref text NOT NULL,
    input jsonb NOT NULL,
    fingerprint text NOT NULL,
    fact jsonb NOT NULL,
    runtime_seq bigint NOT NULL DEFAULT -1 CHECK (runtime_seq >= -1),
    send_committed boolean NOT NULL DEFAULT false,
    cancel_requested boolean NOT NULL DEFAULT false,
    UNIQUE (id, session_id),
    CHECK (fact->>'id' = id AND fact->>'dispatch_key' = dispatch_key
        AND fact->>'session_id' = session_id AND fact->>'workspace_id' = workspace_id),
    CHECK (fact->'owner'->>'owner_id' = owner_id AND fact->'owner'->>'owner_ref' = owner_ref),
    CHECK (fact->>'status' IN ('queued','starting','running','waiting_input','unknown','succeeded','failed','interrupted')),
    CHECK (fact->>'send_state' IN ('not_sent','sending','accepted','fenced','unknown')),
    CHECK ((fact->>'last_seq')::bigint >= 0)
);
ALTER TABLE public.managed_sessions ADD CONSTRAINT managed_sessions_execution_fk
    FOREIGN KEY (active_execution_id, session_id) REFERENCES public.managed_executions(id, session_id);
CREATE UNIQUE INDEX managed_executions_active_session ON public.managed_executions(session_id)
    WHERE send_committed AND fact->>'status' IN ('starting','running','waiting_input','unknown');
CREATE INDEX managed_executions_recovery ON public.managed_executions(id)
    WHERE send_committed AND fact->>'status' IN ('starting','running','waiting_input','unknown');

CREATE INDEX managed_execution_workspace_active ON public.managed_executions(workspace_id)
    WHERE fact->>'status' IN ('queued','starting','running','waiting_input','unknown');

-- A stale request from a previous managed turn must not be attributed to a
-- later execution of the same Session.
ALTER TABLE public.session_tokens ADD COLUMN managed_execution_id text;
ALTER TABLE public.session_tokens ADD CONSTRAINT session_tokens_managed_execution_fk
    FOREIGN KEY (managed_execution_id, session_id)
    REFERENCES public.managed_executions(id, session_id) ON DELETE CASCADE;
CREATE UNIQUE INDEX session_tokens_managed_execution ON public.session_tokens(managed_execution_id)
    WHERE managed_execution_id IS NOT NULL;

-- Immutable committed snapshots: subscriptions can resume after a process crash.
CREATE TABLE public.managed_execution_events (
    execution_id text NOT NULL REFERENCES public.managed_executions(id),
    seq bigint NOT NULL,
    fact jsonb NOT NULL,
    cause text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (execution_id, seq)
);
CREATE TABLE public.managed_execution_requests (
    execution_id text NOT NULL REFERENCES public.managed_executions(id),
    kind text NOT NULL CHECK (kind IN ('interrupt','respond','resolve')),
    request_id text NOT NULL,
    payload jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (execution_id, kind, request_id)
);
-- Created only after an authenticated, execution-bound Runtime pending check.
CREATE TABLE public.managed_execution_questions (
    execution_id text NOT NULL REFERENCES public.managed_executions(id),
    request_id text NOT NULL,
    runtime_seq bigint NOT NULL CHECK (runtime_seq >= 0),
    response_id text,
    answered_at timestamptz,
    PRIMARY KEY (execution_id, request_id)
);
