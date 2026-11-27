import { setTimeout as delay } from 'node:timers/promises'

/** Probe a group the caller created for one managed execution. */
export async function waitForProcessGroupExit(pid: number): Promise<boolean> {
  const deadline = Date.now() + 3_000
  do {
    try {
      process.kill(-pid, 0)
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'ESRCH'
    }
    await delay(50)
  } while (Date.now() < deadline)
  return false
}
