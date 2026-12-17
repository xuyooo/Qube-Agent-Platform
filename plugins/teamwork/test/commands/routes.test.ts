import { beforeEach, expect, it } from 'vitest'
import { ApiErrorSchema, CommandResponseSchema, TaskDetailSchema } from '../../contracts/index.js'
import { fail } from '../../server/authz.js'
import { createRoutes } from '../../server/routes.js'
import { draft, principal, setup } from './support.js'

let h: ReturnType<typeof setup>
let route: ReturnType<typeof createRoutes>
beforeEach(() => {
  h = setup()
  route = createRoutes({
    commands: h.service,
    authenticate: async () => principal,
    checkProtocol: async (request) => {
      if (request.headers.get('x-test-protocol') === '2')
        fail('protocol_mismatch', 'Unsupported protocol')
    },
    capabilities: async () => ({
      protocol_major: 1,
      lifecycle: 'active',
      workerReady: true,
      members: false,
      runtimes: [],
    }),
    pluginCommand: async () => Response.json({ owner: 'T6' }),
    events: async () =>
      new Response('event: ready\n\n', { headers: { 'Content-Type': 'text/event-stream' } }),
  })
})
const request = (path: string, value?: unknown, headers = {}) =>
  new Request(`http://test/api/teamwork${path}`, {
    method: value === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    ...(value !== undefined ? { body: JSON.stringify(value) } : {}),
  })
it('fixed capability/events/plugin routes are not interpreted as task IDs', async () => {
  expect((await route(request('/capabilities'))).status).toBe(200)
  expect((await route(request('/events'))).headers.get('content-type')).toBe('text/event-stream')
  expect(await (await route(request('/plugin/commands', {}))).json()).toEqual({ owner: 'T6' })
})
it('rejects unknown fields and malformed JSON with strict 400 schema', async () => {
  const response = await route(request('', { ...draft, owner_id: 'forged' }))
  expect(response.status).toBe(400)
  expect(ApiErrorSchema.parse(await response.json()).code).toBe('invalid_input')
  const malformed = await route(
    new Request('http://test/api/teamwork', { method: 'POST', body: '{' }),
  )
  expect(malformed.status).toBe(400)
})
it('create is 201, asynchronous command is 202, conflict is 409', async () => {
  const created = await route(request('', draft))
  expect(created.status).toBe(201)
  const task = TaskDetailSchema.parse(await created.json()).task
  h.lifecycle.canStartScript.returns({ allowed: true })
  const started = await route(
    request(`/${task.id}/commands`, { command: 'start', request_id: 'start', expected_version: 0 }),
  )
  expect(started.status).toBe(202)
  expect(CommandResponseSchema.parse(await started.json()).version).toBe(1)
  const conflict = await route(
    request(`/${task.id}/commands`, { command: 'pause', request_id: 'pause', expected_version: 0 }),
  )
  expect(conflict.status).toBe(409)
  expect(ApiErrorSchema.parse(await conflict.json()).code).toBe('version_conflict')
})
it('protocol mismatch is 426 and missing task is 404', async () => {
  expect((await route(request('', undefined, { 'x-test-protocol': '2' }))).status).toBe(426)
  expect((await route(request('/missing'))).status).toBe(404)
})
it('validates board and page query parameters', async () => {
  const created = await h.service.create(principal, draft)
  expect((await route(request('?owner_id=other'))).status).toBe(400)
  expect((await route(request(`/${created.task.id}/events?limit=0`))).status).toBe(400)
  expect((await route(request(`/${created.task.id}/events?limit=1`))).status).toBe(200)
  expect((await route(request('?columns=%7Bbad'))).status).toBe(400)
})
