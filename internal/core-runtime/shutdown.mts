import type { ChildProcess } from 'node:child_process'
import type { Server } from 'node:net'

// A namespace init process must handle TERM explicitly. Let Node finish
// pending HTTP requests and child close events without forcing process.exit.
export function installShutdown(server: Server) {
  const children = new Set<ChildProcess>()
  let stopping = false
  process.on('SIGTERM', () => {
    if (stopping) return
    stopping = true
    console.log('[core] SIGTERM', process.pid)
    server.close((error) => {
      if (error) {
        console.error('[core] HTTP shutdown failed', error)
        process.exitCode = 1
        return
      }
      console.log('[core] HTTP closed')
    })
    for (const child of children) {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM')
    }
  })
  return {
    get stopping() {
      return stopping
    },
    track(child: ChildProcess) {
      children.add(child)
      child.once('close', (code, signal) => {
        children.delete(child)
        if (stopping) console.log('[core] child closed', child.pid, code, signal)
      })
    },
  }
}
