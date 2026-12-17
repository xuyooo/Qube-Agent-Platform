import { expect, it } from 'vitest'
import {
  AfsInvalidationOutcomeSchema,
  AfsObservationSchema,
  AfsOperationSchema,
  AfsPathSchema,
} from '../../contracts/index.js'
it('invalidation requires complete bound identity and all-late-applications proof', () => {
  expect(
    AfsInvalidationOutcomeSchema.safeParse({ outcome: 'invalidated', authoritative: true }).success,
  ).toBe(false)
  expect(AfsOperationSchema.safeParse({ op_id: 'old', op_attempt: 0 }).success).toBe(false)
  expect(
    AfsObservationSchema.safeParse({
      external_id: null,
      mode: 'absent',
      observed_at: '2026-01-01T00:00:00Z',
      digest: null,
      invalidated: true,
    }).success,
  ).toBe(false)
})
it('canonical paths reject traversal, redirects, percent encodings and ambiguous roots', () => {
  for (const path of ['/', 'relative', '/a/../b', '/a//b', '/a/./b', '/a/%2f', '/a\\b', '/a/'])
    expect(AfsPathSchema.safeParse(path).success).toBe(false)
  expect(AfsPathSchema.safeParse('/mnt/afs/output/.result').success).toBe(true)
})
