import * as E from '../../../internal/types/managed-execution.js'

export class RuntimeHttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    // Never print server messages, authorization headers or prompts in runner errors.
    super(`Managed runtime HTTP ${status}: ${code}`)
  }
}

/** Test transport only. No retry, recovery policy, or production admission logic. */
export class HttpRuntime implements E.ManagedRuntimePort {
  private readonly base: URL
  constructor(
    url: string,
    private readonly token: string,
    private readonly timeoutMs = 5000,
    private readonly transport: typeof fetch = fetch,
  ) {
    this.base = new URL(url)
    if (
      !['http:', 'https:'].includes(this.base.protocol) ||
      this.base.username ||
      this.base.password
    )
      throw new Error('Expected HTTP(S) runtime URL without embedded credentials')
    if (!token || !Number.isSafeInteger(timeoutMs) || timeoutMs <= 0)
      throw new Error('Token and positive integer timeout are required')
  }

  private async request(
    route: { method: string; path: string },
    body?: object,
    target?: E.RuntimeTarget,
  ) {
    const url = new URL(
      route.path.replace(':key', encodeURIComponent(target?.dispatch_key ?? '')),
      this.base,
    )
    if (route.method === 'GET' && target)
      url.searchParams.set('expected_runtime_instance_id', target.expected_runtime_instance_id)
    const response = await this.transport(url, {
      method: route.method,
      headers: { authorization: `Bearer ${this.token}`, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(this.timeoutMs),
      redirect: 'error',
    })
    // Do not treat a gateway/authentication 404 as a runtime not_found fact.
    const value: unknown = await response.json()
    if (route === E.MANAGED_RUNTIME_ROUTES.lookup && response.status === 404) {
      const missing = E.RuntimeLookupOutcomeSchema.safeParse(value)
      if (missing.success && missing.data.outcome === 'not_found') return missing.data
    }
    if (route === E.MANAGED_RUNTIME_ROUTES.lookup && response.status === 200) {
      const found = E.RuntimeLookupOutcomeSchema.parse(value)
      if (found.outcome !== 'found') throw new Error('Runtime lookup status/body mismatch')
    }
    if (response.status !== 200) {
      const error = E.ManagedExecutionErrorSchema.parse(value)
      if (error.status !== response.status) throw new Error('Runtime error status/body mismatch')
      throw new RuntimeHttpError(error.status, error.code)
    }
    return value
  }

  async capabilities() {
    return E.ManagedRuntimeCapabilitiesSchema.parse(
      await this.request(E.MANAGED_RUNTIME_ROUTES.capabilities),
    )
  }
  async dispatch(input: E.RuntimeDispatchInput) {
    const body = E.RuntimeDispatchInputSchema.parse(input)
    const fact = E.RuntimeExecutionFactSchema.parse(
      await this.request(E.MANAGED_RUNTIME_ROUTES.dispatch, body),
    )
    this.checkFact(fact, body, body.execution_id, body.session_id)
    return fact
  }
  async lookup(input: E.RuntimeTarget) {
    const target = E.RuntimeTargetSchema.parse(input)
    const result = E.RuntimeLookupOutcomeSchema.parse(
      await this.request(E.MANAGED_RUNTIME_ROUTES.lookup, undefined, target),
    )
    if (result.outcome === 'found') this.checkFact(result.execution, target)
    return result
  }
  async fence(input: E.RuntimeTarget) {
    const target = E.RuntimeTargetSchema.parse(input)
    const result = E.RuntimeFenceOutcomeSchema.parse(
      await this.request(E.MANAGED_RUNTIME_ROUTES.fence, target, target),
    )
    if (result.outcome === 'accepted') this.checkFact(result.execution, target)
    if (
      result.outcome === 'fenced' &&
      (result.dispatch_key !== target.dispatch_key ||
        result.runtime_instance_id !== target.expected_runtime_instance_id)
    )
      throw new Error('Runtime fence identity mismatch')
    return result
  }
  async interrupt(input: E.RuntimeInterruptInput) {
    const body = E.RuntimeInterruptInputSchema.parse(input)
    const result = E.RuntimeInterruptOutcomeSchema.parse(
      await this.request(E.MANAGED_RUNTIME_ROUTES.interrupt, body, body),
    )
    if ('execution' in result) this.checkFact(result.execution, body, body.execution_id)
    return result
  }
  private checkFact(
    fact: E.RuntimeExecutionFact,
    target: E.RuntimeTarget,
    executionId?: string,
    sessionId?: string,
  ) {
    if (
      fact.dispatch_key !== target.dispatch_key ||
      fact.runtime_instance_id !== target.expected_runtime_instance_id ||
      (executionId !== undefined && fact.execution_id !== executionId) ||
      (sessionId !== undefined && fact.session_id !== sessionId)
    )
      throw new Error('Runtime execution identity mismatch')
  }
}
