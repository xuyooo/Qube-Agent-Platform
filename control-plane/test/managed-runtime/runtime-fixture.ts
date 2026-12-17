import { randomUUID } from 'node:crypto'
import { setTimeout } from 'node:timers/promises'
import type {
  ManagedRuntimePort,
  RuntimeDispatchInput,
  RuntimeTarget,
} from '../../../internal/types/managed-execution.js'
import { TERMINAL_EXECUTION_STATUSES } from '../../../internal/types/managed-execution.js'
import { type HttpRuntime, RuntimeHttpError } from './http-runtime.js'

export interface RuntimeFixtureOptions {
  workspace: string
  caller: RuntimeDispatchInput['caller']
  owner: RuntimeDispatchInput['owner']
  prompt: string
}

/** Per-case namespacing for the fixed identities in the F1 shared suite. */
export async function runtimeFixture(http: HttpRuntime, options: RuntimeFixtureOptions) {
  const { runtime_instance_id: instanceId } = await http.capabilities()
  const prefix = `f2-${randomUUID()}-`
  const key = (value: string) => (value.startsWith(prefix) ? value : prefix + value)
  const target = (value: RuntimeTarget): RuntimeTarget => ({
    dispatch_key: key(value.dispatch_key),
    expected_runtime_instance_id: value.expected_runtime_instance_id,
  })
  const attempts = new Map<string, string>()
  const runtime: ManagedRuntimePort = {
    capabilities: () => http.capabilities(),
    dispatch: async (input) => {
      const dispatch_key = key(input.dispatch_key)
      const execution_id = key(input.execution_id)
      try {
        const fact = await http.dispatch({
          ...input,
          dispatch_key,
          execution_id,
          session_id: input.session_id ? key(input.session_id) : undefined,
          workspace_id: options.workspace,
          caller: options.caller,
          owner: options.owner,
          prompt: `${options.prompt}\n${input.prompt}`,
        })
        attempts.set(dispatch_key, execution_id)
        return fact
      } catch (error) {
        // A timeout, malformed ACK or 503 may follow acceptance. Keep its identity
        // for lookup/cleanup; 404 never silently declares such work stopped.
        if (!(error instanceof RuntimeHttpError) || error.status === 503)
          attempts.set(dispatch_key, execution_id)
        throw error
      }
    },
    lookup: (input) => http.lookup(target(input)),
    fence: (input) => http.fence(target(input)),
    interrupt: (input) =>
      http.interrupt({
        ...target(input),
        execution_id: key(input.execution_id),
        request_id: key(input.request_id),
      }),
  }
  return {
    runtime,
    instanceId,
    close: async () => {
      const failures: Error[] = []
      for (const [dispatch_key, execution_id] of attempts) {
        try {
          const t = { dispatch_key, expected_runtime_instance_id: instanceId }
          const found = await http.lookup(t)
          if (found.outcome === 'not_found')
            throw new Error(`Unknown execution during cleanup: ${dispatch_key}`)
          if (found.execution.execution_id !== execution_id)
            throw new Error(`Cleanup identity mismatch: ${dispatch_key}`)
          if (TERMINAL_EXECUTION_STATUSES.some((s) => s === found.execution.status)) continue
          await http.interrupt({
            ...t,
            execution_id,
            request_id: `${prefix}cleanup-${dispatch_key}`,
          })
          const deadline = Date.now() + 10_000
          let stopped = false
          do {
            const current = await http.lookup(t)
            if (
              current.outcome === 'found' &&
              current.execution.execution_id === execution_id &&
              TERMINAL_EXECUTION_STATUSES.some((s) => s === current.execution.status)
            ) {
              stopped = true
              break
            }
            if (current.outcome === 'not_found') break
            await setTimeout(100)
          } while (Date.now() < deadline)
          if (!stopped) throw new Error(`Cleanup not confirmed: ${dispatch_key}; inspect manually`)
        } catch (error) {
          failures.push(new Error(`Cleanup failed for ${dispatch_key}`, { cause: error }))
        }
      }
      if (failures.length)
        throw new AggregateError(failures, 'Runtime cleanup requires manual inspection')
    },
  }
}
