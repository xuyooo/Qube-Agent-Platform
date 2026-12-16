import { createHash } from 'node:crypto'
import { z } from 'zod'
import * as C from '../../../../plugins/teamwork/contracts/index.js'
import { afsEvidenceSource, matchesOperation, providerIdentity } from './evidence'

const snapshotChunk = providerIdentity.extend({
  snapshot_id: C.IdSchema, seal: z.unknown(), size: z.string().regex(/^[0-9]+(?![\s\S])/),
  data: z.string(),
})
const chunkSize = 512 * 1024

export function decodeSnapshotFile(
  raw: unknown, operation: C.AfsOperation, providerId: string, snapshotId: string,
  artifact: C.Artifact, offset: number,
): Uint8Array | 'binding_mismatch' | 'content_changed' {
  const chunk = snapshotChunk.parse(raw)
  if (chunk.provider_id !== providerId || chunk.snapshot_id !== snapshotId ||
      !matchesOperation(chunk.seal, operation)) return 'binding_mismatch'
  const bytes = Buffer.from(chunk.data, 'base64')
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > artifact.size_bytes ||
      Number(chunk.size) !== artifact.size_bytes || bytes.toString('base64') !== chunk.data ||
      bytes.length !== Math.min(chunkSize, artifact.size_bytes - offset)) return 'content_changed'
  return bytes
}

export async function verifySnapshot(
  input: C.AfsArtifactVerificationInput,
  providerId: string,
  read: (path: string, offset: number) => Promise<unknown>,
): Promise<C.AfsArtifactVerificationOutcome> {
  const { operation, submission, artifacts } = input
  const metadata = snapshotChunk.parse(await read('', 0))
  if (
    metadata.provider_id !== providerId || !matchesOperation(metadata.seal, operation) ||
    metadata.size !== '0' || metadata.data !== ''
  ) return { outcome: 'unknown', reason: 'binding_mismatch' }

  for (const artifact of artifacts) {
    const hash = createHash('sha256')
    let offset = 0
    do {
      const bytes = decodeSnapshotFile(
        await read(artifact.path, offset), operation, providerId, metadata.snapshot_id, artifact, offset,
      )
      if (typeof bytes === 'string') return { outcome: 'unknown', reason: bytes }
      hash.update(bytes)
      offset += bytes.length
    } while (offset < artifact.size_bytes)
    if ('sha256:' + hash.digest('hex') !== artifact.checksum) {
      return { outcome: 'unknown', reason: 'content_changed' }
    }
  }

  const latest = snapshotChunk.parse(await read('', 0))
  if (
    latest.provider_id !== providerId || latest.snapshot_id !== metadata.snapshot_id ||
    !matchesOperation(latest.seal, operation)
  ) return { outcome: 'unknown', reason: 'binding_mismatch' }
  const digest = 'sha256:' + createHash('sha256').update(C.afsArtifactManifest(input), 'utf8').digest('hex')
  if (digest !== submission.digest) return { outcome: 'unknown', reason: 'content_changed' }
  return {
    outcome: 'verified', operation, run_id: submission.run_id, submitted_at: submission.submitted_at,
    digest, source: afsEvidenceSource, snapshot_id: metadata.snapshot_id, checked_at: new Date().toISOString(),
  }
}
