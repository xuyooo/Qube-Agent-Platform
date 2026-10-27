import { expect, it } from 'vitest'
import {
  type OwnershipEvidence,
  assertNativeResponseContinuesTurn,
  assertOwnedEntryDenied,
} from './ownership-evidence.js'

const before: OwnershipEvidence = {
  turnIds: ['turn-1'],
  agentCallIds: [],
  runtimeAcceptances: 1,
  executionId: 'exec-1',
  sessionId: 'session-1',
}
const denied = { allowed: false, reason: 'session_owned' } as const
const allowed = { allowed: true, session_id: 'session-1', execution_id: 'exec-1' } as const

it('accepts unchanged evidence (assertion-tool self-test, not Core isolation)', () => {
  assertOwnedEntryDenied(denied, before, structuredClone(before))
  assertNativeResponseContinuesTurn(allowed, before, structuredClone(before))
})
it.each([
  { turnIds: ['turn-1', 'turn-2'] },
  { agentCallIds: ['hidden'] },
  { runtimeAcceptances: 2 },
  { executionId: 'exec-2' },
  { sessionId: 'session-2' },
])('detects forbidden side effects: %j', (patch) => {
  const after = { ...before, ...patch }
  expect(() => assertOwnedEntryDenied(denied, before, after)).toThrow()
  expect(() => assertNativeResponseContinuesTurn(allowed, before, after)).toThrow()
})
it('rejects an allowed ordinary entry and a denied or misdirected native response', () => {
  expect(() => assertOwnedEntryDenied(allowed, before, before)).toThrow()
  expect(() => assertNativeResponseContinuesTurn(denied, before, before)).toThrow()
  expect(() =>
    assertNativeResponseContinuesTurn({ ...allowed, execution_id: 'other' }, before, before),
  ).toThrow()
})
