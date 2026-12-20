import type { ChildProcess } from 'node:child_process'
import type { Server, Socket } from 'node:net'

interface Terminal {
  close(code?: number): void
  terminate(): void
  once(event: 'close', callback: () => void): unknown
}

// One gate per app. Hono can receive another request on a connection that
// was already open when server.close() stopped accepting new connections.
export class Drain {
  stopping = false
  private terminals = new Set<Terminal>()
  readonly deadline = new AbortController()
  onDrained = () => {}
  onDeadline = () => {}

  async start<T extends { start(): Promise<void>; destroy(): void }>(bridge: T) {
    if (this.stopping) throw new Error('Shutting down')
    const cancel = () => bridge.destroy()
    this.deadline.signal.addEventListener('abort', cancel, { once: true })
    try {
      await bridge.start()
      return bridge
    } catch (error) {
      bridge.destroy()
      throw error
    } finally {
      this.deadline.signal.removeEventListener('abort', cancel)
    }
  }

  watch(socket: Terminal) {
    this.terminals.add(socket)
    socket.once('close', () => this.terminals.delete(socket))
    if (this.stopping) socket.terminate()
  }

  begin() {
    this.stopping = true
    for (const socket of this.terminals) socket.close(1001)
    setTimeout(() => {
      for (const socket of this.terminals) socket.terminate()
    }, 2000).unref()
  }
}

export function installShutdown(server: Server, drain = new Drain()) {
  const children = new Set<ChildProcess>()
  const connections = new Set<Socket>()
  server.on('connection', (socket) => {
    connections.add(socket)
    socket.once('close', () => connections.delete(socket))
  })
  function stopHelpers() {
    for (const child of children) {
      if (child.exitCode === null && child.signalCode === null && !child.killed)
        child.kill('SIGTERM')
    }
  }

  process.on('SIGTERM', () => {
    if (drain.stopping) return
    console.log('[core] SIGTERM', process.pid)
    drain.begin()
    server.close((error) => {
      if (error) {
        console.error('[core] HTTP shutdown failed', error)
        process.exitCode = 1
      } else {
        console.log('[core] HTTP closed')
      }
      drain.onDrained()
      // A file proxy may still be reading the upload when TERM arrives.
      stopHelpers()
    })

    // Leave time for ACP/runtime teardown inside the 20s container grace.
    setTimeout(() => {
      drain.deadline.abort()
      drain.onDeadline()
      for (const socket of connections) socket.destroy()
      stopHelpers()
    }, 12000).unref()
    setTimeout(() => {
      console.error('[core] shutdown deadline exceeded')
      for (const child of children) child.kill('SIGKILL')
      process.exit(1)
    }, 18000).unref()
  })
  return {
    get stopping() {
      return drain.stopping
    },
    track(child: ChildProcess) {
      children.add(child)
      child.once('close', (code, signal) => {
        children.delete(child)
        if (drain.stopping) console.log('[core] child closed', child.pid, code, signal)
      })
    },
  }
}
