import { expect, it } from 'vitest'
import {
  DispatchExecutionInputSchema,
  PrepareExecutionInputSchema,
  PreparedExecutionSchema,
  RuntimeDispatchInputSchema,
  managedExecutionJsonSchemas,
} from '../../../../internal/types/managed-execution.js'
import { runtimeInput } from '../contracts/runtime.contract.js'
it('Core prepare has no execution ID; Core dispatch requires one; Runtime wire stays exact', () => {
  const runtime = runtimeInput()
  const { execution_id: _id, ...prepare } = runtime
  expect(PrepareExecutionInputSchema.parse(prepare)).toEqual(prepare)
  expect(PrepareExecutionInputSchema.safeParse(runtime).success).toBe(false)
  expect(DispatchExecutionInputSchema.safeParse(prepare).success).toBe(false)
  expect(DispatchExecutionInputSchema.parse(runtime)).toEqual(runtime)
  expect(RuntimeDispatchInputSchema.parse(runtime)).toEqual(runtime)
  expect(RuntimeDispatchInputSchema.safeParse({ ...runtime, prepared: true }).success).toBe(false)
  expect(managedExecutionJsonSchemas.runtimeChat.required?.slice().sort()).toEqual([
    'caller',
    'dispatch_key',
    'execution_id',
    'expected_runtime_instance_id',
    'owner',
    'prompt',
    'workspace_id',
  ])
  expect(Object.keys(managedExecutionJsonSchemas.runtimeChat.properties ?? {}).sort()).toEqual([
    'caller',
    'dispatch_key',
    'execution_id',
    'expected_runtime_instance_id',
    'owner',
    'prompt',
    'session_id',
    'workspace_id',
  ])
  expect(managedExecutionJsonSchemas.prepare).toBeTruthy()
  expect(PreparedExecutionSchema.shape.session_id.safeParse(null).success).toBe(false)
  expect(PreparedExecutionSchema.shape.runtime_instance_id.safeParse(null).success).toBe(false)
})
