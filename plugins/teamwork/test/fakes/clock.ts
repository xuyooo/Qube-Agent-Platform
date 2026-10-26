import type { Clock } from '../../server/ports.js'

export class FakeClock implements Clock {
  private time: number
  constructor(start: string | number = '2026-01-01T00:00:00.000Z') {
    this.time = new Date(start).getTime()
    this.check()
  }
  private check() {
    if (!Number.isFinite(this.time)) throw new Error('Invalid fake time')
  }
  now(): Date {
    return new Date(this.time)
  }
  advance(milliseconds: number): void {
    if (!Number.isFinite(milliseconds) || milliseconds < 0) throw new Error('Invalid time advance')
    this.time += milliseconds
    this.check()
  }
}
