# T2 RunLifecycle (3.2.2)

Import `createRunLifecycle` from `server/run-lifecycle/index.ts`. It implements
the frozen six-method RunLifecycle; the production server entry remains unwired.
The original blocker and its resolution are retained in the T2 handoff report;
`contract-gap.test.ts` is now the three-case prepare contract regression.

## Factory and calling rules

Inject `repos`, `execution`, `queue`, `clock`, `lifecycle`, trusted `ownerId` and
`buildInput(task, run)`. The last callback supplies only the initial prompt,
expected runtime instance and optional explicit session. Host/T4 must resolve
these from trusted context without starting a turn. The factory supplies the
workspace, key, owner and caller itself. No caller-supplied ExecutionOwner is used.

Create factories per authenticated owner/job scope (including T1's injected
StateMachine) rather than storing a mutable global owner. T5 takes owner_id from
its persisted job and Task. Every method rechecks Task ownership before replay.
The callback is invoked outside transactions, and its result is frozen once in
the database; changing the callback after a restart does not change an old Run.

`claim`, `project`, `applyOutcome` use the supplied transaction. All mutations
lock Task before touching related Run/WorkItem/Session/command/event rows.
They never acquire Settings after Task. Callers needing both locks must acquire
Settings first. Dispatch admission locks Settings then Task and calls the
injected lifecycle guard. Task/WorkItem writes use expected version + 1; Run
writes use the previous applied_exec_seq. Database operations are sequential.

Claim accepts a pristine queued Run and the next attempt for that slot. Normal
claims require the persisted epoch and ready/in_progress Task. T1's retry is the
explicit exception: an applied, safely retryable terminal coordinator attempt
on blocked(execution_failed) allows epoch + 1 before T1 saves its updated Task
in that same transaction. T5 retries must also commit the epoch/status update
with claim, as T1 does. Claim does not dispatch or replace an active unknown Run.

Project validates owner/key/workspace/execution/session/runtime identity. It
allows the first prepared seq=0 binding, ignores old/duplicate sequence numbers
after binding, and absorbs all changes to terminal execution facts. It does not
convert Core text into a business submission. A terminal fact caller should call
`applyOutcome` in the same transaction; T2's external-action methods do this.
Outcome updates business state, event, durable wakeup and outcome marker
atomically, once. Task success never means done. Member reports become submitted,
not accepted; absent reports block the item. T3 resource work, T5 control-intent
convergence and M2 dependency/member admission remain separate responsibilities.

## Durable dispatch protocol

The existing CommandRecord repository stores immutable internal receipts under
`teamwork:run:<run-id>` (not T1's user-command scope):

- `prepare`: the exact PrepareExecutionInput in response, including prompt and
  whether session was omitted. It commits before Core prepare can run.
- `dispatch`: the execution ID and at-most-once send decision. It commits only
  after prepare identity/session binding has committed, and before Core dispatch.
- `dispatch-uncertain`: audit evidence that a previous send decision has no
  confirmed result. It never substitutes for a Core execution fact.

These records are required recovery state; do not garbage-collect them while
their Run can be revisited. There is no process cache or second execution ledger.
The generated prepared session is bound in the domain but is not added to the
original input if the caller omitted session_id.

Prepare ACK loss safely re-enters prepare with the persisted input, including
after cancellation, then fences the same prepared identity. Dispatch ACK loss
only reads the persisted execution ID. A crash between the send receipt commit
and I/O also does not replay. Null/404/elapsed time never proves not-sent.
When a read has no confirmed result, the active Run is retained and Task gets an
execution_unknown reason when no higher-priority intent/resource block exists.
The Run may remain queued because no Core unknown fact was received. T5/operator
can observe or target interrupt/fence; T2 does not manufacture an execution seq
or a local terminal fact to release the slot. Errors propagate to the caller.

Task epoch/control are rechecked around external actions. Core's atomic targeted
fence protects the final check-to-send race. Delivered interrupt is projected as
the returned fact, never treated as proof of stopping. Persistent resolution
actor/evidence/time from T1 are reused unchanged on every resolve retry; Core
request idempotency plus terminal absorption protects ACK-loss/out-of-order cases.

Only failed facts with retryable + definitely_not_sent evidence, a not_sent/fenced
send state and no manual resolution get safe_to_retry and bounded 10/30/120-second
retry dates for attempts 1/2/3. T5 creates new runs; T2 never resends old keys.
Resource resolved/waiting_resource and submit_review/result_run_id are preserved.

## Checks

From `plugins/teamwork`, install existing lockfile dependencies in this package,
`internal/types`, and `control-plane` (the latter supplies F0's PG harness types).

```text
npm exec -- vitest list --config server/run-lifecycle/vitest.config.mts
npm exec -- vitest run --config server/run-lifecycle/vitest.config.mts
npm run typecheck
npm exec -- biome check server/run-lifecycle
npm run check:imports
npm run build
```

Default `npm test` discovers only `test/**`. The local config explicitly finds
this subtree; no global runner changes or passWithNoTests are used. The same
lifecycle contract runs with F1 InMemoryRepos/FakeQueue or D1 PostgreSQL/pg-boss,
always using F1 FakeExecution and scripted LifecycleGuard.

For actual PostgreSQL validation, provide a dedicated TEST_DATABASE_URL with
PostgreSQL 13+, CREATEDB and pgcrypto privileges, then run:

```text
node server/run-lifecycle/run-pg.mjs
```

This command fails when the environment is absent; skipped PG cases are not a
pass. F0 createTestDatabase creates one random database per example, migrates only
that generated database, and cleans it up after checking its recorded name/OID
and ownership. There is no TRUNCATE or queue-clearing setup. The explicit race
uses two checked-out clients and pg_blocking_pids, plus another connection for
uncommitted Run/job visibility. No fixed sleep simulates contention.

These are domain/fake tests, not real Core/runtime/AFS or final Q1 acceptance.
