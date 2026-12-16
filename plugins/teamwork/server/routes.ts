import { ZodError } from 'zod'
import * as C from '../contracts/index.js'
import { CommandError, type Principal, authorize, fail } from './authz.js'
import type { Commands } from './commands.js'
import type { Deliveries } from './deliveries.js'

export interface RouteDependencies {
  deliveries?: Deliveries
  commands: Commands
  authenticate(request: Request): Promise<Principal>
  /** T6 supplies protocol/lifecycle and administrator command handlers. */
  capabilities(principal: Principal): Promise<C.Capabilities>
  checkProtocol(request: Request, principal: Principal): Promise<void>
  pluginCommand(request: Request, principal: Principal): Promise<Response>
  /** Assembly supplies an owner-filtered durable invalidation stream. */
  events(request: Request, principal: Principal): Promise<Response>
}
const json = (value: unknown, status = 200) => Response.json(value, { status })
async function body(request: Request): Promise<unknown> {
  try {
    return await request.json()
  } catch {
    fail('invalid_input', 'Expected a JSON body')
  }
}
/** Fetch-compatible handler; I1a mounts it under /api/teamwork in its test app.
 * No production registration and no dependency on CP's global router/pool.
 */
export function createRoutes(deps: RouteDependencies) {
  return async (request: Request): Promise<Response> => {
    try {
      const principal = await deps.authenticate(request)
      authorize(principal)
      const url = new URL(request.url)
      const prefix = '/api/teamwork'
      if (url.pathname !== prefix && !url.pathname.startsWith(`${prefix}/`))
        fail('not_found', 'Route not found')
      const path = url.pathname.slice(prefix.length).replace(/\/$/, '')
      const method = request.method
      // Reserved fixed paths precede every task ID match.
      if (path === '/capabilities' && method === 'GET')
        return json(C.CapabilitiesSchema.parse(await deps.capabilities(principal)))
      await deps.checkProtocol(request, principal)
      if (path === '/events' && method === 'GET') return await deps.events(request, principal)
      if (path === '/plugin/commands' && method === 'POST')
        return await deps.pluginCommand(request, principal)
      if (['/capabilities', '/events', '/plugin/commands'].includes(path))
        fail('not_found', 'Route not found')
      if (!path) {
        if (method === 'POST')
          return json(
            await deps.commands.create(
              principal,
              C.CreateTaskInputSchema.parse(await body(request)),
            ),
            201,
          )
        if (method === 'GET') {
          const raw = Object.fromEntries(url.searchParams)
          let columns: unknown = undefined
          if (raw.columns) {
            try {
              columns = JSON.parse(raw.columns)
            } catch {
              fail('invalid_input', 'Invalid column cursors')
            }
          }
          return json(
            await deps.commands.list(principal, C.BoardQuerySchema.parse({ ...raw, columns })),
          )
        }
      }
      const segments = path
        .split('/')
        .slice(1)
        .map((s) => {
          try {
            return decodeURIComponent(s)
          } catch {
            return fail('invalid_input', 'Invalid path encoding')
          }
        })
      const [id, action, question, respond] = segments
      if (!id) fail('not_found', 'Route not found')
      if (
        segments.length === 4 &&
        action === 'artifacts' &&
        question &&
        respond === 'download' &&
        method === 'GET' &&
        deps.deliveries
      )
        return await deps.deliveries.download(principal, id, question)
      if (segments.length === 1 && method === 'GET')
        return json(await deps.commands.get(principal, id))
      if (segments.length === 2 && method === 'GET') {
        const kinds = {
          'work-items': 'workItems',
          runs: 'runs',
          sessions: 'sessions',
          artifacts: 'artifacts',
          events: 'events',
        } as const
        if (Object.hasOwn(kinds, action)) {
          const raw = Object.fromEntries(url.searchParams)
          const query = C.PageQuerySchema.parse({
            ...raw,
            ...(raw.limit !== undefined ? { limit: Number(raw.limit) } : {}),
          })
          return json(
            await deps.commands.page(principal, id, kinds[action as keyof typeof kinds], query),
          )
        }
      }
      let response: C.CommandResponse | undefined
      if (segments.length === 2 && method === 'POST') {
        if (action === 'commands')
          response = await deps.commands.commands(
            principal,
            id,
            C.TaskCommandSchema.parse(await body(request)),
          )
        if (action === 'inputs')
          response = await deps.commands.inputs(
            principal,
            id,
            C.InputRequestSchema.parse(await body(request)),
          )
      }
      if (
        segments.length === 4 &&
        action === 'requests' &&
        respond === 'respond' &&
        method === 'POST'
      )
        response = await deps.commands.respond(
          principal,
          id,
          question,
          C.RespondRequestSchema.parse(await body(request)),
        )
      if (response)
        return json(
          C.CommandResponseSchema.parse(response),
          response.status === 'accepted' ? 202 : 200,
        )
      fail('not_found', 'Route not found')
    } catch (error) {
      if (error instanceof CommandError) return json(error.body, error.body.status)
      if (error instanceof ZodError)
        return json(
          {
            status: 400,
            code: 'invalid_input',
            message: 'Request does not match the Teamwork schema',
          },
          400,
        )
      // ExecutionPort uses the frozen platform error shape; map only known codes.
      if (typeof error === 'object' && error !== null && 'status' in error && error.status === 404)
        return json({ status: 404, code: 'not_found', message: 'Not found' }, 404)
      if (typeof error === 'object' && error !== null && 'status' in error && error.status === 409)
        return json(
          {
            status: 409,
            code:
              'code' in error && error.code === 'request_conflict'
                ? 'idempotency_conflict'
                : 'invalid_transition',
            message: 'Execution request conflicts with the current turn',
          },
          409,
        )
      return json(
        { status: 503, code: 'unavailable', message: 'Teamwork operation unavailable' },
        503,
      )
    }
  }
}
