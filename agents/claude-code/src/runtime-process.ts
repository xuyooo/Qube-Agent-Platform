import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { readlinkSync } from 'node:fs'
import type { SpawnOptions } from '@anthropic-ai/claude-agent-sdk'
import { safeChildEnvironment } from './managed-security.js'

const children = new Set<ChildProcessWithoutNullStreams>()
let verifiedNamespace: string | undefined

export function mountNamespace(): string | null {
  if (process.platform !== 'linux') return null
  try {
    const own = readlinkSync('/proc/self/ns/mnt')
    for (const child of children) {
      if (!child.pid || readlinkSync(`/proc/${child.pid}/ns/mnt`) !== own) return null
    }
    if (children.size) verifiedNamespace = own
    return verifiedNamespace === own ? own : null
  } catch {
    return null
  }
}

/** Native Node spawn only: no shell, container wrapper, or caller-supplied PID. */
export function spawnRuntimeProcess(options: SpawnOptions): ChildProcessWithoutNullStreams {
  const child = spawn(options.command, options.args, {
    cwd: options.cwd,
    env: safeChildEnvironment(options.env),
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
    signal: options.signal,
  })
  children.add(child)
  child.once('spawn', () => { mountNamespace() })
  child.once('exit', () => { children.delete(child) })
  child.once('close', () => { children.delete(child) })
  return child
}

/** Observe the same directly spawned CLI before any task needs an AFS probe. */
export async function observeStartupNamespace(command: string, cwd: string): Promise<void> {
  if (process.platform !== 'linux') return
  const child = spawnRuntimeProcess({
    command,
    args: ['--version'],
    cwd,
    env: process.env,
    signal: AbortSignal.timeout(2_000),
  })
  child.stdout.resume()
  child.stderr.resume()
  child.once('error', () => {})
  await new Promise<void>((resolve) => child.once('close', () => resolve()))
}
