# Local Teamwork PostgreSQL harness

Run from `control-plane` after `npm ci --ignore-scripts`:

```powershell
# Supply a secret URL through your local shell/CI secret manager, not a committed file.
# TEST_DATABASE_URL=postgresql://<test-user>:<secret>@<test-host>:5432/<admin-database>
npm run test:teamwork
```

Only `TEST_DATABASE_URL` is accepted. It must include host, user, password and database; an omitted port means 5432, and omitted sslmode means disable. Supply sslmode/TLS certificate parameters explicitly for TLS deployments. Other query parameters are rejected. These explicit settings prevent node-postgres from silently using PGHOST/PGUSER/PGPASSWORD/PGPORT/PGSSLMODE/PGOPTIONS defaults. The harness never reads production `DATABASE_URL`, starts Docker/services, changes environment variables, or falls back to PGlite. Missing configuration is a failing suite, not a skipped success. This is separate from `npm test` and the deployed `test:e2e` suite.

Use a **dedicated disposable test PostgreSQL server**. pg-boss 12.18.1 requires PostgreSQL 13 or newer; validate the actual production-supported major in Claude's environment report. The role must have CONNECT to the administrative database, CREATEDB, and ownership/cleanup rights on databases it creates. The server must provide `pgcrypto`, and the role must be permitted to execute `CREATE EXTENSION pgcrypto` in its own database (`001_init.sql` requires it). Missing privileges/extensions fail setup; the harness does not elevate privileges or skip migrations. Ensure the CI job has Node 22.12+ and server support matching pg-boss. Credentials/URLs must not appear in logs or screenshots.

Each test file gets a fresh `qap_teamwork_<random UUID hex>` database created from template0. The input URL's database is used only for version/identity queries and CREATE/DROP DATABASE; no application SQL or migrations run there. URL query parameters that override database/host/port/options are rejected. All application clients and pg-boss use the generated database, with pg-boss receiving an injected adapter over that pool. Concurrent test processes get distinct names.

The harness resolves `control-plane/migrations` from its module location and invokes the shared, connection-free `services/db/migrations.ts` runner. All actual ordered SQL files are applied, starting with squashed `001_init.sql` through the current checkout's latest migration; future 149/150 are picked up automatically. No bootstrap account or hand-copied domain schema is added. The test-only claim table is infrastructure evidence, not a domain WorkItem/Run implementation.

Smoke coverage:

- Two distinct backend PIDs and `current_database()` equal the recorded temporary database.
- The real migration ledger exactly matches SQL filenames; a second run applies zero files and pgcrypto is present.
- A deliberately failing temporary SQL file rolls back its DDL and ledger entry.
- Two PoolClients contend for a single row. The observer checks `pg_blocking_pids` as a database barrier before releasing the winner; no fixed sleep or single-connection Promise.all substitutes for contention.
- pg-boss sends with the writer's transaction adapter. A separate reader cannot see uncommitted work; rollback leaves no job, commit makes exactly the committed job visible and fetchable.

Normal teardown stops pg-boss, ends the pool, verifies the recorded database name, OID and ownership, then drops **only** that database. It never truncates/drops the input database or enumerates/deletes databases by prefix, and does not force-terminate unrelated clients. Setup failures attempt the same cleanup. A killed process or leaked client may leave the generated database; the error reports its name/OID without credentials. Inspect those exact recorded identifiers before manual cleanup; do not bulk-delete by prefix. A failed identity check refuses deletion. Record cleanup failures as failed evidence, not a passing test run.

For Claude: record commit SHA, Node/pg-boss/PostgreSQL versions, SQLSTATE, redacted output, observed tests and cleanup outcome. Failures from SQL can include schema details; sanitize before sharing. PostgreSQL absence means this gate is **unverified**, even if migration unit tests and TypeScript pass. The harness must be run on real PG to verify CREATEDB/pgcrypto, migrations, locks, queue transactions and cleanup. I1b real Runtime tests require their own authenticated Runtime environment in addition to this database.
