import { spawn, type ChildProcess } from 'node:child_process'
import { readlinkSync } from 'node:fs'

const children = new Set<ChildProcess>()
let verifiedNamespace: string | undefined

export function mountNamespace(): string | null {
  if (process.platform !== 'linux') return null
  try {
    const own = readlinkSync('/proc/self/ns/mnt')
    for (const child of children) {
      if (!child.pid || readlinkSync(`/proc/${child.pid}/ns/mnt`) !== own) return null
    }
    if (children.size > 0) verifiedNamespace = own
    return verifiedNamespace === own ? own : null
  } catch {
    return null
  }
}

export function trackAcpChild(child: ChildProcess): void {
  children.add(child)
  child.once('spawn', () => { mountNamespace() })
  child.once('exit', () => { children.delete(child) })
  child.once('close', () => { children.delete(child) })
}

export async function primeAcpMountNamespace(program: string, cwd: string): Promise<void> {
  if (process.platform !== 'linux') return
  const child = spawn(program, ['--version'], { cwd, stdio: 'ignore' })
  trackAcpChild(child)
  const timeout = setTimeout(() => child.kill('SIGKILL'), 2_000)
  child.once('error', () => {})
  await new Promise<void>((resolve) => {
    child.once('close', () => {
      clearTimeout(timeout)
      resolve()
    })
  })
}
