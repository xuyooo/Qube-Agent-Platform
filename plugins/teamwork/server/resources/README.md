# Coordinator ResourceManager (T3)

Import `createResourceManager`, `resourceRoot`, and `resourceRunPath` from `./index.js`.
No production registration is added here; I1a assembles this factory.

```ts
const resources = createResourceManager({ repos, queue, clock, afs, ownerId })
await resources.prepare(taskId)
```

`ownerId` is authenticated host/job scope, fixed for the factory lifetime. Never reuse a
mutable owner field across requests. Actor arguments are trusted authenticated callers,
not raw HTTP bodies. Owner/admin ReviewInput is required; worker operate uses the fixed
internal `{id:'teamwork',kind:'system'}` actor. T4 submits review through T1, then the
owner-scoped worker calls seal with its trusted owner principal.

## Resource layout and admission

The coordinator layer uses one current `type=mount` Resource per Task/workspace. That row
owns both its newly created AFS object (`external_id`) and its mount lifecycle:
create -> mount -> seal; release uses unmount -> revoke; restore uses a new mount generation.
It does not create a redundant independently mutable share row targeting the same object.
The trusted workspace is Task.coordinator_id, authorized/frozen by T1 start. No AFS calls
occur for backlog. Member/multiple-workspace resources are explicitly rejected here and
belong to M2, not an implicit fallback.

The mount root is `/mnt/teamwork/tw-<32 hex of SHA256([ownerId,taskId])>`.
Coordinator output is `resourceRunPath(root,runId) + '/<file>'`; the helper hashes runId,
so IDs cannot inject path segments. T4 must use these helpers and persist Artifact metadata.
A1/provider still must verify physical object binding, prevent path/alias escapes and enforce
tenant permissions; hashing and schema checks alone do not prove physical isolation.

T5 prepares resources BEFORE claiming an active Run. All mutations require no active Runs
(including queued/unknown); seal additionally requires the current succeeded coordinator
submission and no outstanding required work. New writes obey Settings -> Task lock order;
disabled prevents new write/seal but permits controlled cleanup. Draining permits existing
Tasks to finish. T6 remains the lifecycle guard; this module does not change Task state,
Task resource summaries, or Run execution projections. T5 derives summaries from returned
current resources and applies Task transitions using its own Task lock/version rules.

Release requires pause/cancel intent or cancelled Task; accepted done artifacts are retained.
Restore is allowed only in an executing/blocked/ready Task with no control intent. Neither
restore nor release mutates an ordinary in_review Task. Cancel changes the Task before
cleanup and invalidates any concurrent T1 verification snapshot.

## Persistence and recovery

Each new operation has a UUID and Resource.op_attempt + 1 (never reset; exhaustion rejects).
Internal CommandRecord scope `teamwork:resource:<resourceId>` retains:

- `operation:<opId>`: complete immutable AfsOperation, including original path/external ID.
- `sent:<opId>`: committed send decision. Only its winning transaction sends once.
- `confirmed:<opId>` or `invalidated:<opId>`: correlated trusted result/evidence.
- `not-sent:<opId>`: local cancellation before any committed send decision.
- `review:<opId>`: full persisted submission and artifacts with the seal identity.
- `snapshot:<opId>`: immutable input/snapshot/source binding.
- `verification:<proof-hash>`: successful verification audit, never reused as fresh proof.

Keep these records while the resource/old operations/reviews remain reachable. Do not apply
user-command cleanup TTLs to them. Resource updates, operation intent, event and wakeup queue
write share a transaction and old op_id/version CAS. Each DB operation is awaited serially.
No AFS method runs in a DB transaction; no process map is used for recovery.

Default bounded wait and lease are 30 seconds (`timeoutMs` can be injected for testing).
A send decision followed by a crash, exception, timeout, rejected invocation, malformed or
mismatched response retains uncertainty. Even a crash before the actual network send is
conservative: no automatic replay after a persisted send. A late response after the bound
is consumed by the promise machinery but cannot overwrite a newer database state.
Unsent intent can resume once under Task lock or be cancelled locally without inventing
external invalidation. Only those proven unsent resources can release without an external ID.

Current ro/absent, lease expiry and human resolved references never clear a sent operation.
probe reads verifyOperation and fresh bound observation. Permanent invalidation is recorded
but produces failed/blocked, not a fabricated successful mount/seal/revoke; a later method
issues a NEW operation. If create lost its external ID and it cannot be recovered from a
trusted observation, retain uncertainty for management investigation. This implementation
chooses conservative create occupancy rather than lease-only takeover/orphan creation.
No create is duplicated automatically, so no orphan cleanup path is needed for its own calls.

The provider observation/evidence timestamp must be within this call's injected Clock interval;
stale or future timestamps fail closed. A1 must provide authenticated fresh observations and
comparable timestamps. Permission drift is persisted without converting it to mutation success.
A0/A1 management must establish permanent invalidation; verifyOperation does not fence anything.

## Review and consumers

seal freezes the exact review before sending; confirmed current ro alone is not readiness.
verify always probes again and calls verifyArtifacts for fresh bytes and immutable snapshot
proof. It checks all returned binding fields and timestamps, current Task/Run/Resource,
full manifest, run output paths, and fixed snapshot identity. Existing DB checksum or
probe.digest is never a substitute. A repeated seal/verify does not repeat the seal mutation.

T4 computes the submission digest using public afsArtifactManifest and SHA-256 over its UTF-8
text, with the current stable resource identity and persisted Artifact rows. Seal op_id/attempt
are intentionally not part of that digest. I1a injects the frozen FakeAfs or A1 implementation;
only tests use certifyArtifacts/setFile/invalidateOperation controls.

T5 transitions to in_review only after seal returns ready and rechecking Task/resource versions;
T1 accept does its existing prepare -> external verify -> Task/Resource CAS. verify does not
bump Task.version or Resource.version on success, preserving that contract. Snapshot immutability
is the provider guarantee covering the interval between verification and acceptance.

## Checks

From plugins/teamwork (default npm test does not discover server/resources):

```text
npm exec -- vitest list --config server/resources/vitest.config.mts
npm exec -- vitest run --config server/resources/vitest.config.mts
npm run typecheck
npm exec -- biome check server/resources
npm run check:imports
npm run build
node server/resources/run-pg.mjs
```

PG tests reuse F0 createTestDatabase for a fresh random isolated database per example and
identity-checked cleanup. The input administrative database is never migrated or cleared.
Supply TEST_DATABASE_URL for PostgreSQL 13+, CREATEDB and pgcrypto privileges. The explicit
runner exits 1 without it; default local suite marks PG tests skipped. No PGlite fallback.

Real A0 controller/FUSE extensions and A1 authenticated adapters remain missing product code,
not merely unavailable test environments. Fake tests do not claim production AFS safety,
filesystem/snapshot isolation, durable provider fencing, or deployment readiness.
