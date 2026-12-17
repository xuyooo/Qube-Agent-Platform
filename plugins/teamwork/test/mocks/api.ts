import { ZodError } from 'zod'
import type { TeamworkClient } from '../../contracts/client.js'
import * as C from '../../contracts/index.js'
import { FakeTeamworkClient } from '../fakes/client.js'
import { FakeError } from '../fakes/control.js'
import { detailFixture, epoch, runFixture, taskFixture } from './fixtures.js'

export async function sevenStateClient() {
  const client = new FakeTeamworkClient()
  await client.repos.withTx(async (tx) => {
    for (const status of C.TaskStatusSchema.options) {
      const task = taskFixture({ id: `task-${status}`, status, title: `Fixture: ${status}` })
      await client.repos.insertTask(tx, task)
      const commands: Record<C.TaskStatus, C.CommandName[]> = {
        backlog: ['update_draft', 'set_priority', 'start', 'cancel'],
        ready: ['pause', 'cancel', 'set_priority'],
        in_progress: ['pause', 'cancel', 'set_priority'],
        blocked: ['resolve_execution', 'cancel'],
        in_review: ['accept', 'rework', 'cancel'],
        done: [],
        cancelled: [],
      }
      client.details.set(task.id, detailFixture(task, { allowed_commands: commands[status] }))
      if (status === 'blocked')
        await client.repos.insertRun(
          tx,
          runFixture({ id: 'run-unknown', task_id: task.id, status: 'unknown' }),
        )
      if (status === 'in_review') {
        const submission: C.Submission = {
          run_id: 'review-run',
          summary: 'Fixture submission',
          artifact_ids: [],
          criteria_evidence: [{ criterion: 'Deliver evidence', evidence: 'Test fixture' }],
          digest: 'fixture-digest',
          submitted_at: epoch,
        }
        await client.repos.insertRun(
          tx,
          runFixture({
            id: 'review-run',
            task_id: task.id,
            dispatch_key: 'review-dispatch',
            status: 'succeeded',
            result: submission,
          }),
        )
        await client.repos.saveTask(tx, { ...task, result_run_id: 'review-run', version: 1 }, 0)
        client.details.set(
          task.id,
          detailFixture(
            { ...task, result_run_id: 'review-run', version: 1 },
            { current_submission: submission, allowed_commands: ['accept', 'rework', 'cancel'] },
          ),
        )
      }
    }
  })
  return client
}

/** Fetch-compatible adapter. Supply to HTTP clients; no global fetch mutation. */
export function createApiMock(client: TeamworkClient) {
  return async (request: Request): Promise<Response> => {
    try {
      const url = new URL(request.url)
      const path = url.pathname
        .replace(/^\/api\/teamwork\/?/, '')
        .split('/')
        .filter(Boolean)
        .map(decodeURIComponent)
      if (!/^\/api\/teamwork(?:\/|$)/.test(url.pathname)) throw new FakeError(404, 'not_found')
      if (request.method === 'GET' && path[0] === 'capabilities')
        return Response.json(await client.capabilities())
      if (request.method === 'GET' && path[0] === 'events') {
        let unsubscribe: (() => void) | undefined
        let closed = false
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            const close = () => {
              if (!closed) {
                closed = true
                controller.close()
                unsubscribe?.()
              }
            }
            unsubscribe = client.subscribe({
              onEvent(event) {
                if (!closed)
                  controller.enqueue(
                    new TextEncoder().encode(
                      `id: ${event.id}\nevent: invalidate\ndata: ${JSON.stringify(event)}\n\n`,
                    ),
                  )
              },
              onConnection(state) {
                if (state === 'disconnected') close()
              },
            })
            if (closed) unsubscribe()
            if (request.signal.aborted) close()
            else request.signal.addEventListener('abort', close, { once: true })
          },
          cancel() {
            closed = true
            unsubscribe?.()
          },
        })
        return new Response(stream, { headers: { 'content-type': 'text/event-stream' } })
      }
      if (!path.length) {
        if (request.method === 'POST')
          return Response.json(
            await client.create(C.CreateTaskInputSchema.parse(await request.json())),
            { status: 201 },
          )
        if (request.method === 'GET') {
          const q: Record<string, unknown> = Object.fromEntries(url.searchParams)
          if (typeof q.columns === 'string') q.columns = JSON.parse(q.columns)
          return Response.json(await client.list(C.BoardQuerySchema.parse(q)))
        }
      }
      const [id, route, question, action] = path
      if (request.method === 'GET' && id) {
        if (!route) return Response.json(await client.get(id))
        const query = C.PageQuerySchema.parse({
          ...(url.searchParams.has('cursor') ? { cursor: url.searchParams.get('cursor') } : {}),
          ...(url.searchParams.has('limit')
            ? { limit: Number(url.searchParams.get('limit')) }
            : {}),
        })
        if (route === 'work-items') return Response.json(await client.workItems(id, query))
        if (route === 'runs') return Response.json(await client.runs(id, query))
        if (route === 'sessions') return Response.json(await client.sessions(id, query))
        if (route === 'artifacts') return Response.json(await client.artifacts(id, query))
        if (route === 'events') return Response.json(await client.activity(id, query))
      }
      if (request.method === 'POST' && id) {
        const body = await request.json()
        let result: C.CommandResponse | undefined
        if (route === 'commands')
          result = await client.commands(id, C.TaskCommandSchema.parse(body))
        if (route === 'inputs') result = await client.inputs(id, C.InputRequestSchema.parse(body))
        if (route === 'requests' && question && action === 'respond')
          result = await client.respond(id, question, C.RespondRequestSchema.parse(body))
        if (result)
          return Response.json(result, { status: result.status === 'accepted' ? 202 : 200 })
      }
      throw new FakeError(404, 'not_found')
    } catch (error) {
      if (
        !(error instanceof FakeError || error instanceof ZodError || error instanceof SyntaxError)
      )
        throw error
      const e =
        error instanceof FakeError ? error : new FakeError(400, 'invalid_input', String(error))
      return Response.json(
        C.ApiErrorSchema.parse({ status: e.status, code: e.code, message: e.message }),
        { status: e.status },
      )
    }
  }
}
