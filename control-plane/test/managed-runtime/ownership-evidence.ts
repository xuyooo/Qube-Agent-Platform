import assert from 'node:assert/strict'
import {
  type ExecutionAdmissionOutcome,
  ExecutionAdmissionOutcomeSchema,
} from '../../../internal/types/managed-session.js'

/** P2 supplies real DB/runtime observations around ONE isolated entry invocation.
 * These are test observations, not a new admission port or implementation.
 */
export interface OwnershipEvidence {
  turnIds: string[]
  agentCallIds: string[]
  runtimeAcceptances: number
  executionId: string
  sessionId: string
}

export const ORDINARY_ENTRY_CASES = [
  'workspace_chat',
  'system_workspace_chat',
  'mcp_call_agent',
  'agent_call_delivery',
  'pending_message_drain',
  'scheduler',
  'connector',
] as const

function assertUnchanged(before: OwnershipEvidence, after: OwnershipEvidence) {
  assert.deepEqual([...after.turnIds].sort(), [...before.turnIds].sort(), 'must not create a turn')
  assert.deepEqual(
    [...after.agentCallIds].sort(),
    [...before.agentCallIds].sort(),
    'must not create a hidden AgentCall',
  )
  assert.equal(after.runtimeAcceptances, before.runtimeAcceptances, 'must not dispatch new work')
  assert.equal(after.sessionId, before.sessionId, 'must retain the session')
  assert.equal(after.executionId, before.executionId, 'must retain the execution')
}

export function assertOwnedEntryDenied(
  outcome: ExecutionAdmissionOutcome,
  before: OwnershipEvidence,
  after: OwnershipEvidence,
) {
  const parsed = ExecutionAdmissionOutcomeSchema.parse(outcome)
  assert.equal(parsed.allowed, false, 'ordinary entry must be denied')
  assertUnchanged(before, after)
}

export function assertNativeResponseContinuesTurn(
  outcome: ExecutionAdmissionOutcome,
  before: OwnershipEvidence,
  after: OwnershipEvidence,
) {
  const parsed = ExecutionAdmissionOutcomeSchema.parse(outcome)
  assert.equal(parsed.allowed, true, 'valid native response must be allowed')
  if (parsed.allowed) {
    assert.equal(parsed.session_id, before.sessionId)
    assert.equal(parsed.execution_id, before.executionId)
  }
  assertUnchanged(before, after)
}
