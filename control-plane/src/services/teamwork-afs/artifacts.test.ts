import { expect, it } from 'vitest'
import type { AfsOperation, Artifact } from '../../../../plugins/teamwork/contracts/index.js'
import { decodeSnapshotFile } from './artifacts'
import { afsEvidenceSource, encodeOperation } from './evidence'

const provider = 'a'.repeat(64)
const operation: AfsOperation = {
  operation: 'seal', task_id: 'task', owner_id: 'owner', workspace_id: 'member',
  resource_id: 'r', op_id: 'op', op_attempt: 1, external_id: 'vol', path: '/mnt/teamwork/tw-1',
}
const file: Artifact = {
  id: 'f', task_id: 'task', work_item_id: 'item', run_id: 'run', path: operation.path + '/report.csv',
  size_bytes: 3, checksum: 'sha256:' + '0'.repeat(64), media_type: 'text/csv', created_at: new Date().toISOString(),
}
const chunk = {
  provider_id: provider, source: afsEvidenceSource, snapshot_id: 'snapshot',
  seal: encodeOperation(operation), size: '3', data: 'YWJj',
}
it('binds delivery bytes to the original provider, snapshot, seal, size and offset', () => {
  const read = (patch: Partial<typeof chunk>, offset = 0) =>
    decodeSnapshotFile({ ...chunk, ...patch }, operation, provider, 'snapshot', file, offset)
  expect(read({})).toEqual(Buffer.from('abc'))
  expect(read({ data: 'YmM=' }, 1)).toEqual(Buffer.from('bc'))
  expect(read({ snapshot_id: 'other' })).toBe('binding_mismatch')
  expect(read({ provider_id: 'b'.repeat(64) })).toBe('binding_mismatch')
  expect(read({ seal: { ...chunk.seal, op_id: 'old' } })).toBe('binding_mismatch')
  expect(read({ size: '5' })).toBe('content_changed')
  expect(read({ data: 'YQ==' })).toBe('content_changed')
})
