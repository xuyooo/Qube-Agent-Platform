# F2 managed runtime HTTP runner

Test infrastructure only; no production Core/runtime implementation. Consume F0 wire schemas/routes and F1 `runtimeContract`/`FakeRuntime` directly. Default tests use real loopback HTTP with F1 fake behavior; they do not prove real runtime, Core ownership, PG or AFS safety.

## Local checks

Install the committed dependencies with `npm ci --ignore-scripts --no-audit --no-fund` in `control-plane`, `plugins/teamwork`, and `internal/types`. From `control-plane`:

```powershell
npm test -- test/managed-runtime
node node_modules/typescript/bin/tsc -p test/managed-runtime/tsconfig.json
node node_modules/@biomejs/biome/bin/biome check test/managed-runtime
```

Default CP discovery includes `*.test.ts`; `runtime.live.ts` is deliberately excluded. The dedicated F2 tsconfig includes live runner source and transitive frozen contracts without requiring unrelated CP production modules.

## API cases and evidence

| API / window | Assertions |
|---|---|
| GET /executions/capabilities | Frozen schema, runtime kind/protocol, all four safety capabilities required in live mode |
| POST /chat | Ten concurrent identical keys give one identity; fake acceptance count is exactly one; changed payload 409 |
| Instance mismatch | Dispatch/lookup/fence/interrupt return 412; fake has zero acceptance/fence side effects |
| GET /executions/:key | Encoded key and expected instance query; structured 404 is non-authoritative; auth/gateway errors are not absence |
| POST /executions/:key/fence | Fence before acceptance blocks dispatch; accepted key returns its fact; forgotten registry is not authoritative |
| POST /executions/:key/interrupt | Wrong execution cannot cancel; delivered is not stopped; held old interrupt leaves next turn untouched |
| ACK loss, timeout | No implicit retry; accepted fact survives; timeout can precede eventual acceptance |
| Duplicate/old seq and terminal absorption | Lookup exposes retained state after fake event injection; 500 seeded shuffled traces include repeated seq and post-terminal events |
| Runner validation | Invalid wire bodies, HTTP/body error mismatch and wrong execution identity fail |
| Live fixture | Independent case namespaces, returned-key reuse, targeted cleanup, unknown cleanup fails visibly |

500 seeded sequences test fake ordering through HTTP, not real Core dispatch/interrupt/resolve property acceptance. F1 fake fault methods are only invoked in local tests; no fault-control HTTP endpoints are invented.

## Four real runtime startup profiles (future environment verification)

R1/R2/R3 must first implement the frozen managed HTTP routes and authentication. Current baseline startup commands below are source-mapped, **not executed or certified by F2**. Use isolated disposable runtime workspaces and supported Linux runtime/container environments; full agent startup also launches ttyd/tmux and dufs. Do not run these against a user workspace or infer readiness from `/health` alone.

Set server `PORT`, `WORKSPACE_DIR`, `CP_URL`, `WORKSPACE_ID` and CP-provided `WORKSPACE_TOKEN`. CP must serve usable model configuration, credentials and skills. The server's `WORKSPACE_TOKEN` authenticates its outbound CP calls; it is not automatically the incoming managed-route credential. R1/R2/R3 must document that credential provisioning and instance lifecycle; F2 intentionally does not invent server environment variables for them.

| MANAGED_RUNTIME_KIND | Package working directory | Build / start | Execution backend and additional prerequisites |
|---|---|---|---|
| claude-code | agents/claude-code | npm run build; npm start | Claude Agent SDK 0.3.283; configured provider/model credentials; per-turn handle isolation from R1 |
| codex | agents/codex | npm run build; npm start | `codex-acp` executable on PATH; no argv; `INITIAL_AGENT_MODE=agent-full-access`; R2 bridge isolation |
| goose | agents/goose | npm run build; npm start | `goose acp --with-builtin developer,summon`; per-session `GOOSE_PATH_ROOT`; provider/model config; R2 isolation |
| dsh | agents/dsh | npm run build; npm start | DshBridge launches Node `runtime/launcher.js <generated Cordis config>`; valid runtime.json/model config and DSH packages; R3 isolation |

Common server default PORT is 3001. For four simultaneous environments assign separate ports (for example 3101–3104) and isolated workspace volumes. The runner only connects to one specified environment and does not spawn, deploy, restart or provision it.

## Explicit live invocation

From `control-plane`, set these runner variables to provisioned test values. Never commit tokens:

```powershell
$env:MANAGED_RUNTIME_KIND = 'claude-code' # repeat separately: codex, goose, dsh
$env:MANAGED_RUNTIME_URL = 'http://127.0.0.1:3101'
# Supply MANAGED_RUNTIME_TOKEN via the environment's secret mechanism.
$env:MANAGED_RUNTIME_WORKSPACE_ID = 'dedicated-test-workspace'
$env:MANAGED_RUNTIME_OWNER_ID = 'test-owner'
$env:MANAGED_RUNTIME_OWNER_REF = 'test-task'
$env:MANAGED_RUNTIME_ACTOR_ID = 'test-owner'
$env:MANAGED_RUNTIME_SERVICE_ID = 'core'
$env:MANAGED_RUNTIME_PROMPT = 'Approved harmless test prompt for the provisioned fixture'
npx --no-install vitest run -c test/managed-runtime/vitest.live.config.ts
```

Missing required variables, capability mismatch, schema mismatch, or unavailable endpoints fail rather than skip. Caller/owner must correspond to the authenticated Core test principal; client-supplied identity is not a substitute for server authorization. The live runner uses fresh per-case IDs; provision the test runtime to accept new sessions for that principal.

The shared F1 suite compares snapshots while a turn is running. Provide a deterministic test model/controlled runtime backend that holds completion and seq steady during the concurrent dispatch and fence observations. A freely progressing model can change seq between requests; do not weaken these assertions or call such a run deterministic. Release/interrupt control and actual process-stop observation belong in R1/R2/R3's environment harness.

The runner records accepted or ambiguous dispatch identities for cleanup, interrupts only those executions, and waits for terminal lookup (up to 10 seconds plus request latency). 404, instance drift, unknown, or unconfirmed stop fail cleanup and require manual inspection; there is no session-wide kill or automatic replay. Cleanup failures report generated keys. No registry records are deleted by the runner.

## O tools and remaining real acceptance

`ownership-evidence.ts` exports entry names and assertions around P2-provided real evidence. `assertOwnedEntryDenied` checks denial plus unchanged turn IDs, AgentCall IDs, runtime acceptance count, session and execution; `assertNativeResponseContinuesTurn` checks allowed response on that exact turn with no new dispatch. Self-tests contain positive/negative evidence only, not a pretend Core admission implementation.

P2/G1 must invoke actual workspace chat, system-workspace direct chat, MCP call_agent, AgentCall delivery, pending drain, scheduler and connector entrypoints, collecting DB/runtime observations before and after each isolated call. Also test respond/reconnect proxies, stale requests, stop/delete/restart races, and ordinary Chat/AgentCall regression. The exported case list is not a claim that all integration call paths were exercised.

Claude's final acceptance must run against the unified integration SHA: four real runtime backends, process handle/cancel isolation, registry lifetime independent of bridge LRU, restart/ACK-loss windows, Core projection/resolve and ownership, and ordinary chat regression. Real PG, AFS/probe, Docker, lifecycle/cutover and G0–G5 remain separate gates.
