import * as C from '../contracts/index.js'

export class TeamworkApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
  }
}
const base = '/api/teamwork'
const part = encodeURIComponent

export async function teamworkRequest<T>(
  path: string,
  schema: { parse(value: unknown): T },
  body?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  const headers = new Headers({ 'X-Teamwork-Protocol': '1' })
  if (body !== undefined) headers.set('Content-Type', 'application/json')
  const response = await fetch(base + path, {
    method: body === undefined ? 'GET' : 'POST',
    credentials: 'same-origin',
    headers,
    signal,
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const json: unknown = await response.json().catch(() => null)
  if (!response.ok) {
    const parsed = C.ApiErrorSchema.safeParse(json)
    throw new TeamworkApiError(
      response.status,
      parsed.success ? parsed.data.message : 'Teamwork 请求失败',
    )
  }
  return schema.parse(json)
}

export function createTeamworkClient(subscribe: C.TeamworkClient['subscribe']): C.TeamworkClient {
  function page(task: string, kind: string, query: C.PageQuery) {
    const { cursor, limit } = C.PageQuerySchema.parse(query)
    const params = new URLSearchParams({ limit: String(limit) })
    if (cursor) params.set('cursor', cursor)
    return `/${part(task)}/${kind}?${params}`
  }
  return {
    capabilities: () => teamworkRequest('/capabilities', C.CapabilitiesSchema),
    create: (input) =>
      teamworkRequest('', C.TaskDetailSchema, C.CreateTaskInputSchema.parse(input)),
    list: (raw) => {
      const { columns, ...filters } = C.BoardQuerySchema.parse(raw)
      const query = new URLSearchParams()
      for (const [key, value] of Object.entries(filters)) if (value) query.set(key, value)
      if (Object.keys(columns).length) query.set('columns', JSON.stringify(columns))
      return teamworkRequest(`?${query}`, C.BoardSnapshotSchema)
    },
    get: (task) => teamworkRequest(`/${part(task)}`, C.TaskDetailSchema),
    commands: (task, input) =>
      teamworkRequest(`/${part(task)}/commands`, C.CommandResponseSchema, input),
    inputs: (task, input) =>
      teamworkRequest(`/${part(task)}/inputs`, C.CommandResponseSchema, input),
    respond: (task, question, input) =>
      teamworkRequest(
        `/${part(task)}/requests/${part(question)}/respond`,
        C.CommandResponseSchema,
        input,
      ),
    workItems: (task, query) =>
      teamworkRequest(page(task, 'work-items', query), C.WorkItemsPageSchema),
    runs: (task, query) => teamworkRequest(page(task, 'runs', query), C.RunsPageSchema),
    sessions: (task, query) => teamworkRequest(page(task, 'sessions', query), C.SessionsPageSchema),
    artifacts: (task, query) =>
      teamworkRequest(page(task, 'artifacts', query), C.ArtifactsPageSchema),
    activity: (task, query) => teamworkRequest(page(task, 'events', query), C.ActivityPageSchema),
    subscribe,
  }
}
