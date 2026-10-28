# T2 contract blocker reproduction

This directory currently contains executable evidence of a frozen-contract gap,
not a completed RunLifecycle implementation. Do not wire it into production or
advance T2's coding status to complete.

From `plugins/teamwork`, with the existing plugin and `internal/types` lockfile
dependencies installed:

```text
npm exec -- vitest list --config server/run-lifecycle/vitest.config.mts
npm exec -- vitest run --config server/run-lifecycle/vitest.config.mts
npm exec -- tsc --noEmit -p server/run-lifecycle/tsconfig.json
npm exec -- biome check server/run-lifecycle
```

The local Vitest configuration explicitly discovers this directory; the plugin's
default `npm test` only discovers `test/**`. The two tests reuse F1 FakeExecution
without modifying it or creating another execution fake.

They demonstrate that a failed dispatch can leave either no execution or a live
execution, with the same outward error. The Run knows only its dispatch key, but
the frozen read API requires the execution ID returned in the lost response.
Calling dispatch again to discover that ID can start work after cancellation.
The deterministic `execution-1` ID in the test is solely a white-box witness of
F1's stored truth, never a proposed recovery algorithm.

Passing these tests confirms the blocker, not lifecycle correctness. No real
PostgreSQL, Runtime, AFS or production integration is exercised. See
`docs/teamwork-next/reports/T2-coding-handoff.md` for the required contract decision.
