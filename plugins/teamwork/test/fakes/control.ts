/** Deterministic fault injection. No production scheduling or business policy. */
export function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}

export class Script<Args extends unknown[], Result> {
  readonly calls: Args[] = []
  private steps: Array<(...args: Args) => Result | Promise<Result>> = []
  constructor(private readonly fallback?: (...args: Args) => Result | Promise<Result>) {}
  next(step: (...args: Args) => Result | Promise<Result>): this {
    this.steps.push(step)
    return this
  }
  returns(value: Result): this {
    return this.next(() => structuredClone(value))
  }
  fails(error = new Error('injected failure')): this {
    return this.next(() => {
      throw error
    })
  }
  hold() {
    const gate = deferred<Result>()
    this.next(() => gate.promise)
    return gate
  }
  readonly invoke = async (...args: Args): Promise<Result> => {
    this.calls.push(args)
    const step = this.steps.shift() ?? this.fallback
    if (!step) throw new Error('Unscripted fake call')
    return step(...args)
  }
}

export class FakeError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message = code,
  ) {
    super(message)
  }
}

export function page<T>(rows: T[], query: { cursor?: string; limit?: number }) {
  const offset = query.cursor === undefined ? 0 : Number(query.cursor)
  if (!Number.isSafeInteger(offset) || offset < 0) throw new FakeError(400, 'invalid_input')
  const limit = query.limit ?? 30
  if (!Number.isInteger(limit) || limit < 1 || limit > 100)
    throw new FakeError(400, 'invalid_input')
  return structuredClone({
    items: rows.slice(offset, offset + limit),
    total: rows.length,
    next_cursor: offset + limit < rows.length ? String(offset + limit) : null,
  })
}
