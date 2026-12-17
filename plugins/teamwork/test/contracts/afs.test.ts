import { createHash } from 'node:crypto'
import { expect, it } from 'vitest'
import {
  type AfsArtifactVerificationInput,
  type AfsOperation,
  afsArtifactManifest,
} from '../../contracts/index.js'
import { FakeAfs } from '../fakes/afs.js'
import { afsArtifactContract, afsEvidenceContract } from './afs.contract.js'
const epoch = '2026-01-01T00:00:00.000Z'
const operation: AfsOperation = {
  owner_id: 'owner-1',
  task_id: 'task-1',
  workspace_id: 'workspace-1',
  resource_id: 'resource-1',
  external_id: 'external-1',
  path: '/mnt/afs/output',
  op_id: 'old',
  op_attempt: 1,
  operation: 'mount',
}
const hash = (bytes: string) => `sha256:${createHash('sha256').update(bytes).digest('hex')}`
afsEvidenceContract('FakeAfs', async () => {
  const afs = new FakeAfs()
  afs.invalidateOperation(operation)
  return {
    afs,
    invalidated: operation,
    live: { ...operation, op_id: 'live', op_attempt: 2 },
    close: async () => {},
  }
})
function artifacts() {
  const afs = new FakeAfs()
  const input: AfsArtifactVerificationInput = {
    operation: { ...operation, operation: 'seal', external_id: 'external-1' },
    submission: {
      run_id: 'run-1',
      summary: 'Result',
      artifact_ids: ['a', 'b'],
      criteria_evidence: [],
      digest: hash(''),
      submitted_at: epoch,
    },
    artifacts: ['a', 'b'].map((id) => ({
      id,
      task_id: 'task-1',
      run_id: 'run-1',
      work_item_id: null,
      path: `/mnt/afs/output/${id}`,
      checksum: hash(id),
      size_bytes: 1,
      media_type: 'text/plain',
      created_at: epoch,
    })),
  }
  for (const a of input.artifacts) afs.setFile(a.path, a.id)
  input.submission.digest = hash(afsArtifactManifest(input))
  return { afs, input }
}
it('read-only receipt verification never executes or probes; missing/failed/unsupported evidence stays unknown', async () => {
  const afs = new FakeAfs()
  expect(await afs.verifyOperation(operation)).toMatchObject({ outcome: 'unknown' })
  afs.invalidateOperation(operation)
  afs.verifyScript.fails(new Error('timeout'))
  expect(await afs.verifyOperation(operation)).toEqual({
    outcome: 'unknown',
    reason: 'unavailable',
  })
  afs.evidenceSupported = false
  expect(await afs.verifyOperation(operation)).toEqual({
    outcome: 'unknown',
    reason: 'unsupported',
  })
  afs.evidenceSupported = true
  expect((await afs.verifyOperation(operation)).outcome).toBe('invalidated')
  expect(afs.executeScript.calls).toHaveLength(0)
  expect(afs.probeScript.calls).toHaveLength(0)
})
it('temporary permission rejection is not proof; restoration does not revive permanently fenced requests', async () => {
  const afs = new FakeAfs()
  afs.revokePermission(operation.resource_id)
  expect(await afs.execute(operation)).toMatchObject({
    outcome: 'rejected',
    definitely_not_applied: true,
  })
  expect((await afs.verifyOperation(operation)).outcome).toBe('unknown')
  afs.restorePermission(operation.resource_id)
  const gate = afs.hold(operation.op_id)
  const delayed = afs.execute(operation)
  afs.invalidateOperation(operation)
  afs.revokePermission(operation.resource_id)
  afs.restorePermission(operation.resource_id)
  const restarted = afs.restart()
  expect(await restarted.verifyOperation(operation)).toMatchObject({ outcome: 'invalidated' })
  gate.resolve()
  expect(await delayed).toMatchObject({ outcome: 'rejected' })
  expect(await restarted.execute(operation)).toMatchObject({ outcome: 'rejected' })
  expect(() => restarted.invalidateOperation({ ...operation, path: '/other' })).toThrow('Immutable')
})
it('ACK loss and restarted clients can recover durable proof without issuing a new mutation', async () => {
  const afs = new FakeAfs()
  afs.invalidateOperation(operation)
  afs.loseNextAck = true
  expect((await afs.execute(operation)).outcome).toBe('uncertain')
  const next = afs.restart()
  expect(await next.verifyOperation(operation)).toMatchObject({ outcome: 'invalidated' })
  expect(next.executeScript.calls).toHaveLength(0)
})
it('revoked owner and foreign artifact reads fail before evidence access', async () => {
  const { afs, input } = artifacts()
  afs.invalidateOperation(operation)
  afs.revokeOwner('owner-1')
  await expect(afs.verifyOperation(operation)).rejects.toMatchObject({ status: 404 })
  await expect(afs.verifyArtifacts(input)).rejects.toMatchObject({ status: 404 })
  expect(afs.verifyScript.calls).toHaveLength(0)
  expect(afs.artifactReadScript.calls).toHaveLength(0)
})
it('fresh bytes and immutable evidence are both mandatory, even with a matching probe digest', async () => {
  const { afs, input } = artifacts()
  afs.setObservation(operation, {
    external_id: operation.external_id,
    mode: 'read_only',
    digest: input.submission.digest,
    observed_at: epoch,
  })
  expect((await afs.verifyArtifacts(input)).outcome).toBe('unknown')
  afs.certifyArtifacts(input)
  const verified = await afs.verifyArtifacts(input)
  expect(verified).toMatchObject({
    outcome: 'verified',
    digest: input.submission.digest,
    run_id: 'run-1',
    submitted_at: epoch,
  })
  expect(await afs.restart().verifyArtifacts(input)).toEqual(verified)
  afs.setFile(input.artifacts[0].path, 'changed')
  expect((await afs.verifyArtifacts(input)).outcome).toBe('unknown')
  // Even a newly issued fixture receipt must not excuse stored checksum mismatch.
  afs.certifyArtifacts(input)
  expect((await afs.verifyArtifacts(input)).outcome).toBe('unknown')
  expect(afs.executeScript.calls).toHaveLength(0)
})
it('manifest array/key ordering is canonical, while review identity and content remain bound', async () => {
  const { afs, input } = artifacts()
  afs.certifyArtifacts(input)
  const reordered = {
    ...input,
    artifacts: [...input.artifacts].reverse(),
    submission: { ...input.submission, artifact_ids: ['b', 'a'] },
  }
  expect(afsArtifactManifest(reordered)).toBe(afsArtifactManifest(input))
  expect((await afs.verifyArtifacts(reordered)).outcome).toBe('verified')
  for (const submission of [
    { ...input.submission, run_id: 'other' },
    { ...input.submission, submitted_at: '2026-01-02T00:00:00.000Z' },
    { ...input.submission, summary: 'changed' },
    { ...input.submission, digest: hash('forged') },
  ])
    expect((await afs.verifyArtifacts({ ...input, submission })).outcome).toBe('unknown')
  for (const change of [
    { task_id: 'other' },
    { resource_id: 'other' },
    { workspace_id: 'other' },
    { external_id: 'other' },
    { op_attempt: 2 },
  ])
    expect(
      (await afs.verifyArtifacts({ ...input, operation: { ...input.operation, ...change } }))
        .outcome,
    ).toBe('unknown')
})
it.each([
  '/elsewhere/a',
  '/mnt/afs/output/../a',
  '/mnt/afs/output//a',
  '/mnt/afs/output/%2e%2e/a',
  '/mnt/afs/output/a\\b',
])('unsafe artifact path %s is refused', async (path) => {
  const { afs, input } = artifacts()
  afs.certifyArtifacts(input)
  expect(
    (
      await afs.verifyArtifacts({
        ...input,
        artifacts: [{ ...input.artifacts[0], path }, input.artifacts[1]],
      })
    ).outcome,
  ).toBe('unknown')
})
it('symlink/alias uncertainty and changes during the read window fail closed', async () => {
  const { afs, input } = artifacts()
  afs.setFile(input.artifacts[0].path, 'a', true)
  afs.certifyArtifacts(input)
  expect((await afs.verifyArtifacts(input)).outcome).toBe('unknown')
  afs.setFile(input.artifacts[0].path, 'a')
  afs.certifyArtifacts(input)
  const gate = afs.artifactReadScript.hold()
  const pending = afs.verifyArtifacts(input)
  afs.setFile(input.artifacts[0].path, 'a') // ABA still changes provider revision.
  gate.resolve()
  expect(await pending).toMatchObject({ outcome: 'unknown', reason: 'content_changed' })
})

it('submission digest is computable before seal, while proof still binds the seal generation', async () => {
  const { afs, input } = artifacts()
  const { op_id: _id, op_attempt: _attempt, operation: _kind, ...stable } = input.operation
  expect(hash(afsArtifactManifest({ ...input, operation: stable }))).toBe(input.submission.digest)
  afs.certifyArtifacts(input)
  const other = { ...input, operation: { ...input.operation, op_attempt: 2 } }
  expect(afsArtifactManifest(other)).toBe(afsArtifactManifest(input))
  expect((await afs.verifyArtifacts(other)).outcome).toBe('unknown')
})
it('revocation during evidence reads prevents stale authorization from returning proof', async () => {
  const afs = new FakeAfs()
  afs.invalidateOperation(operation)
  const gate = afs.verifyScript.hold()
  const pending = afs.verifyOperation(operation)
  afs.revokeOwner('owner-1')
  gate.resolve()
  await expect(pending).rejects.toMatchObject({ status: 404 })
})
it('artifact failures and missing membership never produce a successful verification', async () => {
  const { afs, input } = artifacts()
  afs.certifyArtifacts(input)
  for (const artifact_ids of [['a'], ['a', 'a']])
    expect(
      (await afs.verifyArtifacts({ ...input, submission: { ...input.submission, artifact_ids } }))
        .outcome,
    ).toBe('unknown')
  afs.artifactReadScript.fails(new Error('timeout'))
  expect(await afs.verifyArtifacts(input)).toMatchObject({
    outcome: 'unknown',
    reason: 'unavailable',
  })
  afs.evidenceSupported = false
  expect(await afs.verifyArtifacts(input)).toMatchObject({
    outcome: 'unknown',
    reason: 'unsupported',
  })
})

afsArtifactContract('FakeAfs', async () => {
  const h = artifacts()
  h.afs.certifyArtifacts(h.input)
  return { ...h, close: async () => {} }
})
