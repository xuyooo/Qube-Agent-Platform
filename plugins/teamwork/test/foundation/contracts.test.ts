import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import {
  ACTIVE_EXECUTION_STATUSES,
  RuntimeDispatchInputSchema,
  RuntimeFenceOutcomeSchema,
  RuntimeInterruptOutcomeSchema,
  RuntimeLookupOutcomeSchema,
  managedExecutionJsonSchemas,
} from '../../../../internal/types/managed-execution.js'
import { ExecutionAdmissionInputSchema } from '../../../../internal/types/managed-session.js'
import * as contracts from '../../contracts/index.js'

describe('frozen boundary schemas', () => {
  it('defaults priority and rejects client ownership', () => {
    const input = {
      request_id: 'request',
      title: 'task',
      brief: '',
      acceptance: ['evidence'],
      coordinator_id: 'workspace',
    }
    expect(contracts.CreateTaskInputSchema.parse(input).priority).toBe('normal')
    expect(
      contracts.CreateTaskInputSchema.safeParse({ ...input, owner_id: 'spoofed' }).success,
    ).toBe(false)
  })
  it('requires all seven board columns even when empty', () => {
    const columns = Object.fromEntries(
      contracts.TaskStatusSchema.options.map((s) => [
        s,
        { items: [], total: 0, next_cursor: null },
      ]),
    )
    const board = {
      columns,
      serverTime: '2026-10-25T00:00:00Z',
      snapshotVersion: '1',
      metrics: { tasks: 0, running_runs: 0, waiting_input: 0, retry_due: 0, in_review: 0 },
    }
    expect(contracts.BoardSnapshotSchema.safeParse(board).success).toBe(true)
    const incomplete = Object.fromEntries(
      Object.entries(columns).filter(([key]) => key !== 'backlog'),
    )
    expect(contracts.BoardSnapshotSchema.safeParse({ ...board, columns: incomplete }).success).toBe(
      false,
    )
  })
  it('requires identity and evidence for mutations', () => {
    expect(
      contracts.TaskCommandSchema.safeParse({ command: 'cancel', request_id: 'r' }).success,
    ).toBe(false)
    expect(
      contracts.TaskCommandSchema.safeParse({
        command: 'accept',
        request_id: 'r',
        expected_version: 1,
      }).success,
    ).toBe(false)
    expect(contracts.ReportInputSchema.safeParse({ result: {} }).success).toBe(false)
    expect(contracts.PlanItemsInputSchema.safeParse({ items: [] }).success).toBe(false)
  })
  it('keeps unknown active and lookup absence non-authoritative', () => {
    expect(ACTIVE_EXECUTION_STATUSES).toContain('unknown')
    expect(
      RuntimeLookupOutcomeSchema.safeParse({ outcome: 'not_found', authoritative: true }).success,
    ).toBe(false)
    expect(
      RuntimeLookupOutcomeSchema.safeParse({ outcome: 'not_found', authoritative: false }).success,
    ).toBe(true)
    expect(
      RuntimeFenceOutcomeSchema.safeParse({ outcome: 'not_authoritative', reason: 'registry lost' })
        .success,
    ).toBe(true)
    expect(RuntimeInterruptOutcomeSchema.safeParse({ outcome: 'interrupted' }).success).toBe(false)
  })
  it.each(['claude-code', 'codex', 'goose', 'dsh'])(
    '%s consumes the same dispatch protocol',
    (runtime) => {
      expect(contracts.CapabilitiesSchema.shape.runtimes.element.shape.runtime.parse(runtime)).toBe(
        runtime,
      )
      expect(RuntimeDispatchInputSchema.safeParse({ dispatch_key: 'key' }).success).toBe(false)
      expect(managedExecutionJsonSchemas.runtimeChat.required).toContain(
        'expected_runtime_instance_id',
      )
    },
  )
  it('requires managed admission identity independently of source', () => {
    expect(
      ExecutionAdmissionInputSchema.safeParse({
        session_id: 's',
        workspace_id: 'w',
        caller: { actor_id: 'a', service_id: 'cp' },
        source: 'managed_execution',
        operation: { kind: 'managed_turn' },
      }).success,
    ).toBe(false)
  })
  it('exports every domain schema as serializable JSON schema', () => {
    const schemas = Object.entries(contracts).filter(([name]) => /^[A-Z].*Schema$/.test(name))
    expect(schemas.length).toBeGreaterThan(40)
    for (const [, schema] of schemas)
      expect(JSON.parse(JSON.stringify(z.toJSONSchema(schema as z.ZodType)))).toHaveProperty(
        '$schema',
      )
  })
})
