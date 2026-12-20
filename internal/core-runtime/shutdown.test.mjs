import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
// node --experimental-strip-types --test internal/core-runtime/shutdown.test.mjs
import { test } from 'node:test'
import { installShutdown } from './shutdown.mts'

test('TERM drains a pending HTTP response and stops helpers without respawning', async () => {
  const server = createServer()
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const lifecycle = installShutdown(server)
  const child = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'])
  lifecycle.track(child)
  const request = once(server, 'request')
  const result = fetch(`http://127.0.0.1:${server.address().port}`)
  const [, res] = await request
  const exited = once(child, 'exit')
  const closed = once(server, 'close')
  process.kill(process.pid, 'SIGTERM')
  while (!lifecycle.stopping) await new Promise((resolve) => setImmediate(resolve))
  assert.equal(child.killed, false)
  assert.equal(lifecycle.stopping, true)
  assert.equal(server.listening, false)
  res.end('drained')
  assert.equal(await (await result).text(), 'drained')
  await closed
  await exited
  assert.equal(child.signalCode, 'SIGTERM')
})

test('terminal peers get a close frame and a bounded handshake', async () => {
  const { Drain } = await import('./shutdown.mts')
  const drain = new Drain()
  const events = []
  const terminal = {
    once: () => {},
    close: (code) => events.push(code),
    terminate: () => events.push('terminated'),
  }
  drain.watch(terminal)
  drain.begin()
  assert.deepEqual(events, [1001])
  await new Promise((resolve) => setTimeout(resolve, 2100))
  assert.deepEqual(events, [1001, 'terminated'])
})
