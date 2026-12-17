# T1 command checks

Run from `plugins/teamwork` after installing the existing lockfiles in this package,
`internal/types`, and `control-plane`:

```text
npm run typecheck
npm test -- test/commands
node test/commands/run-pg.mjs
```

The default tests use the F1 shared fakes. PostgreSQL cases explicitly skip when
`TEST_DATABASE_URL` is absent; a skip is not acceptance. The dedicated `run-pg.mjs`
entry fails immediately without that variable. It runs the same command and review
suites using D1 repositories and actual pg-boss transactions, with F1 scripted
domain collaborators. There is no PGlite or database fallback.

Use an administrative connection on a disposable PostgreSQL 13+ test server.
The account needs CREATEDB and permission to install pgcrypto. F0's
`control-plane/test/teamwork/db-harness.ts` creates one uniquely named database,
applies actual migrations, and removes only that database after testing. Each test
truncates only that generated database's Teamwork tables and queue. Do not provide a
production database connection. Do not print connection credentials in reports.

The shared suites cover durable idempotency, owner-before-replay authorization,
version conflicts, ten concurrent start requests, lifecycle rejection, rollback
after real queue insertion, control intents, resolution evidence, input persistence,
and review verification races. Execution projection, actual AFS digest/probe semantics,
full start/drain races, cross-process recovery and the Q1 500-seed integration gate
remain the respective packages' and final independent acceptance responsibilities.

HTTP tests exercise the fetch-compatible route factory directly. `checkProtocol`,
capabilities, plugin commands, and owner-scoped SSE are assembly dependencies;
the test protocol header is only a test stub, not a new public HTTP contract.
