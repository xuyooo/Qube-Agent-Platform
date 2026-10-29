import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AfsArtifactVerificationInput, AfsOperation } from '../../contracts/index.js'
import type { AfsPort } from '../../server/ports.js'
/** Real A1 adapters must consume this suite with externally provisioned proof fixtures. */
export function afsEvidenceContract(
  name: string,
  setup: () => Promise<{
    afs: AfsPort
    invalidated: AfsOperation
    live: AfsOperation
    close(): Promise<void>
  }>,
) {
  describe(`${name}: read-only AFS evidence`, () => {
    let h: Awaited<ReturnType<typeof setup>>
    beforeEach(async () => {
      h = await setup()
    })
    afterEach(async () => {
      await h?.close()
    })
    it('distinguishes permanent invalidation from absence of proof', async () => {
      expect(await h.afs.verifyOperation(h.invalidated)).toMatchObject({
        outcome: 'invalidated',
        operation: h.invalidated,
        covers_all_late_applications: true,
      })
      expect(await h.afs.verifyOperation(h.live)).toMatchObject({ outcome: 'unknown' })
    })
    it.each(['task_id', 'resource_id', 'workspace_id', 'external_id', 'path', 'op_id'] as const)(
      'rejects misbound %s',
      async (field) => {
        expect(
          await h.afs.verifyOperation({
            ...h.invalidated,
            [field]: field === 'path' ? '/different' : 'different',
          }),
        ).toMatchObject({ outcome: 'unknown' })
      },
    )
    it('cannot use another generation or operation kind', async () => {
      expect(
        await h.afs.verifyOperation({ ...h.invalidated, op_attempt: h.invalidated.op_attempt + 1 }),
      ).toMatchObject({ outcome: 'unknown' })
      expect(await h.afs.verifyOperation({ ...h.invalidated, operation: 'revoke' })).toMatchObject({
        outcome: 'unknown',
      })
    })
    it('authorizes before reading or replaying receipts', async () => {
      await expect(
        h.afs.verifyOperation({ ...h.invalidated, owner_id: 'other' }),
      ).rejects.toMatchObject({ status: 404 })
    })
    it('repeated checks preserve the same durable receipt', async () => {
      const a = await h.afs.verifyOperation(h.invalidated)
      const b = await h.afs.verifyOperation(h.invalidated)
      expect(a.outcome).toBe('invalidated')
      if (a.outcome === 'invalidated' && b.outcome === 'invalidated')
        expect(b.receipt_id).toBe(a.receipt_id)
      else throw new Error('Evidence regressed')
    })
  })
}

/** A0 must supply a known immutable snapshot; the port itself only verifies. */
export function afsArtifactContract(
  name: string,
  setup: () => Promise<{
    afs: AfsPort
    input: AfsArtifactVerificationInput
    close(): Promise<void>
  }>,
) {
  describe(`${name}: artifact verification`, () => {
    let h: Awaited<ReturnType<typeof setup>>
    beforeEach(async () => {
      h = await setup()
    })
    afterEach(async () => {
      await h?.close()
    })
    it('verifies a complete immutable review binding repeatedly', async () => {
      for (let i = 0; i < 2; i++)
        expect(await h.afs.verifyArtifacts(h.input)).toMatchObject({
          outcome: 'verified',
          operation: h.input.operation,
          run_id: h.input.submission.run_id,
          submitted_at: h.input.submission.submitted_at,
          digest: h.input.submission.digest,
        })
    })
    it('canonicalizes manifest order', async () => {
      expect(
        (
          await h.afs.verifyArtifacts({
            ...h.input,
            artifacts: [...h.input.artifacts].reverse(),
            submission: {
              ...h.input.submission,
              artifact_ids: [...h.input.submission.artifact_ids].reverse(),
            },
          })
        ).outcome,
      ).toBe('verified')
    })
    it('does not accept a different review or false digest', async () => {
      expect(
        (
          await h.afs.verifyArtifacts({
            ...h.input,
            submission: { ...h.input.submission, summary: 'not the certified review' },
          })
        ).outcome,
      ).toBe('unknown')
      expect(
        (
          await h.afs.verifyArtifacts({
            ...h.input,
            submission: { ...h.input.submission, digest: `sha256:${'0'.repeat(64)}` },
          })
        ).outcome,
      ).toBe('unknown')
    })
    it('authorizes before revealing an immutable snapshot', async () => {
      await expect(
        h.afs.verifyArtifacts({
          ...h.input,
          operation: { ...h.input.operation, owner_id: 'other' },
        }),
      ).rejects.toMatchObject({ status: 404 })
    })
  })
}
