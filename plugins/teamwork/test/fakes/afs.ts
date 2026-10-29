import { createHash } from 'node:crypto'
import {
  type AfsArtifactVerificationInput,
  AfsArtifactVerificationInputSchema,
  type AfsArtifactVerificationOutcome,
  type AfsInvalidationOutcome,
  type AfsObservation,
  type AfsOperation,
  AfsOperationSchema,
  type AfsOutcome,
  afsArtifactManifest,
} from '../../contracts/index.js'
import type { AfsPort, Clock } from '../../server/ports.js'
import { FakeClock } from './clock.js'
import { FakeError, Script, deferred } from './control.js'

interface EvidenceStore {
  invalidations: Map<string, AfsOperation>
  files: Map<string, { bytes: Uint8Array; revision: number; unsafe: boolean }>
  snapshots: Map<
    string,
    { manifest: string; binding: string; id: string; revisions: Map<string, number> }
  >
}
function fingerprint(o: AfsOperation) {
  return JSON.stringify([
    o.owner_id,
    o.task_id,
    o.resource_id,
    o.workspace_id,
    o.external_id,
    o.path,
    o.op_id,
    o.op_attempt,
    o.operation,
  ])
}
function sha256(bytes: string | Uint8Array) {
  return `sha256:${createHash('sha256').update(bytes).digest('hex')}`
}
/** Provider observations/evidence model only; domain leases and recovery belong to T3. */
export class FakeAfs implements AfsPort {
  readonly executeScript = new Script<[AfsOperation], AfsOutcome>((input) => this.apply(input))
  readonly probeScript = new Script<[Parameters<AfsPort['probe']>[0]], AfsObservation>((input) =>
    this.observe(input),
  )
  private observations = new Map<string, AfsObservation>()
  private revoked = new Set<string>()
  private evidence: EvidenceStore = {
    invalidations: new Map(),
    files: new Map(),
    snapshots: new Map(),
  }
  private revokedOwners = new Set<string>()
  readonly verifyScript = new Script<[AfsOperation], void>(() => {})
  readonly artifactReadScript = new Script<[AfsArtifactVerificationInput], void>(() => {})
  evidenceSupported = true
  loseNextAck = false
  private gates = new Map<string, ReturnType<typeof deferred<void>>>()
  constructor(
    readonly clock: Clock = new FakeClock(),
    readonly ownerId = 'owner-1',
  ) {}
  private authorize(ownerId: string) {
    if (ownerId !== this.ownerId || this.revokedOwners.has(ownerId))
      throw new FakeError(404, 'not_found')
  }
  revokeOwner(ownerId: string) {
    this.revokedOwners.add(ownerId)
  }
  /** Test-only restart: provider evidence survives, local scripts/connections do not. */
  restart() {
    const next = new FakeAfs(this.clock, this.ownerId)
    next.evidence = this.evidence
    next.observations = this.observations
    next.revoked = this.revoked
    next.revokedOwners = this.revokedOwners
    next.evidenceSupported = this.evidenceSupported
    return next
  }
  /** Test control representing a trusted provider's durable immutable snapshot receipt. */
  certifyArtifacts(input: AfsArtifactVerificationInput, snapshotId = 'snapshot-1') {
    const parsed = AfsArtifactVerificationInputSchema.parse(input)
    this.evidence.snapshots.set(parsed.operation.op_id, {
      manifest: afsArtifactManifest(parsed),
      binding: fingerprint(parsed.operation),
      id: snapshotId,
      revisions: new Map(
        parsed.artifacts.map((a) => [a.path, this.evidence.files.get(a.path)?.revision ?? -1]),
      ),
    })
  }
  /** Test-only storage fixture; unsafe models symlink, alias, nested mount or path replacement. */
  setFile(path: string, bytes: string, unsafe = false) {
    this.evidence.files.set(path, {
      bytes: new TextEncoder().encode(bytes),
      unsafe,
      revision: (this.evidence.files.get(path)?.revision ?? 0) + 1,
    })
  }
  async verifyOperation(raw: AfsOperation): Promise<AfsInvalidationOutcome> {
    this.authorize(raw.owner_id)
    const input = AfsOperationSchema.parse(raw)
    if (!this.evidenceSupported) return { outcome: 'unknown', reason: 'unsupported' }
    try {
      await this.verifyScript.invoke(input)
    } catch {
      return { outcome: 'unknown', reason: 'unavailable' }
    }
    this.authorize(input.owner_id)
    const proof = this.evidence.invalidations.get(input.op_id)
    if (!proof) return { outcome: 'unknown', reason: 'missing_evidence' }
    if (fingerprint(proof) !== fingerprint(input))
      return { outcome: 'unknown', reason: 'binding_mismatch' }
    return {
      outcome: 'invalidated',
      operation: structuredClone(proof),
      source: 'afs-evidence-v1',
      receipt_id: `invalidation-${input.op_id}`,
      covers_all_late_applications: true,
      checked_at: this.clock.now().toISOString(),
    }
  }
  async verifyArtifacts(
    raw: AfsArtifactVerificationInput,
  ): Promise<AfsArtifactVerificationOutcome> {
    this.authorize(raw.operation.owner_id)
    const parsed = AfsArtifactVerificationInputSchema.safeParse(raw)
    if (!parsed.success) return { outcome: 'unknown', reason: 'binding_mismatch' }
    const input = parsed.data
    if (!this.evidenceSupported) return { outcome: 'unknown', reason: 'unsupported' }
    const proof = this.evidence.snapshots.get(input.operation.op_id)
    if (!proof) return { outcome: 'unknown', reason: 'missing_evidence' }
    if (
      proof.binding !== fingerprint(input.operation) ||
      proof.manifest !== afsArtifactManifest(input)
    )
      return { outcome: 'unknown', reason: 'binding_mismatch' }
    const artifacts = []
    for (const artifact of input.artifacts) {
      const file = this.evidence.files.get(artifact.path)
      if (!file || file.unsafe) return { outcome: 'unknown', reason: 'unsafe_path' }
      if (proof.revisions.get(artifact.path) !== file.revision)
        return { outcome: 'unknown', reason: 'content_changed' }
      const checksum = sha256(file.bytes)
      if (checksum !== artifact.checksum || file.bytes.byteLength !== artifact.size_bytes)
        return { outcome: 'unknown', reason: 'content_changed' }
      artifacts.push({ ...artifact, checksum, size_bytes: file.bytes.byteLength })
    }
    try {
      await this.artifactReadScript.invoke(input)
    } catch {
      return { outcome: 'unknown', reason: 'unavailable' }
    }
    this.authorize(input.operation.owner_id)
    if (
      this.evidence.snapshots.get(input.operation.op_id) !== proof ||
      input.artifacts.some(
        (a) => this.evidence.files.get(a.path)?.revision !== proof.revisions.get(a.path),
      )
    )
      return { outcome: 'unknown', reason: 'content_changed' }
    const digest = sha256(afsArtifactManifest({ ...input, artifacts }))
    if (digest !== input.submission.digest) return { outcome: 'unknown', reason: 'content_changed' }
    return {
      outcome: 'verified',
      operation: structuredClone(input.operation),
      run_id: input.submission.run_id,
      submitted_at: input.submission.submitted_at,
      digest,
      snapshot_id: proof.id,
      source: 'afs-evidence-v1',
      checked_at: this.clock.now().toISOString(),
    }
  }
  private key(input: Pick<AfsOperation, 'workspace_id' | 'path'>) {
    return JSON.stringify([input.workspace_id, input.path])
  }
  setObservation(input: Pick<AfsOperation, 'workspace_id' | 'path'>, observation: AfsObservation) {
    this.observations.set(this.key(input), structuredClone(observation))
  }
  revokePermission(resourceId: string) {
    this.revoked.add(resourceId)
  }
  restorePermission(resourceId: string) {
    this.revoked.delete(resourceId)
  }
  invalidateOperation(input: AfsOperation) {
    const parsed = AfsOperationSchema.parse(input)
    const old = this.evidence.invalidations.get(input.op_id)
    if (old && fingerprint(old) !== fingerprint(parsed))
      throw new Error('Immutable evidence binding')
    this.evidence.invalidations.set(parsed.op_id, parsed)
  }
  hold(opId: string) {
    const gate = deferred<void>()
    this.gates.set(opId, gate)
    return gate
  }
  async execute(input: AfsOperation): Promise<AfsOutcome> {
    this.authorize(input.owner_id)
    const parsed = AfsOperationSchema.parse(input)
    const gate = this.gates.get(input.op_id)
    if (gate) {
      await gate.promise
      this.gates.delete(input.op_id)
    }
    this.authorize(input.owner_id)
    const result = await this.executeScript.invoke(parsed)
    if (this.loseNextAck) {
      this.loseNextAck = false
      return { outcome: 'uncertain', error: 'ACK lost' }
    }
    return result
  }
  probe(input: Parameters<AfsPort['probe']>[0]): Promise<AfsObservation> {
    this.authorize(input.owner_id)
    return this.probeScript.invoke(input)
  }
  private observe(input: Parameters<AfsPort['probe']>[0]): AfsObservation {
    if (this.revoked.has(input.resource_id))
      return {
        external_id: input.external_id,
        mode: 'unknown',
        observed_at: this.clock.now().toISOString(),
        digest: null,
      }
    return {
      ...(this.observations.get(this.key(input)) ?? {
        external_id: input.external_id,
        mode: 'absent' as const,
        digest: null,
      }),
      observed_at: this.clock.now().toISOString(),
    }
  }
  private apply(input: AfsOperation): AfsOutcome {
    if (this.revoked.has(input.resource_id) || this.evidence.invalidations.has(input.op_id))
      return {
        outcome: 'rejected',
        definitely_not_applied: true,
        error: 'permission revoked or operation fenced',
      }
    const observation: AfsObservation = {
      external_id: input.external_id ?? `afs-${input.op_id}`,
      mode:
        input.operation === 'seal'
          ? 'read_only'
          : ['unmount', 'revoke'].includes(input.operation)
            ? 'absent'
            : 'read_write',
      observed_at: this.clock.now().toISOString(),
      digest: this.observations.get(this.key(input))?.digest ?? null,
    }
    this.setObservation(input, observation)
    return { outcome: 'confirmed', observation: structuredClone(observation) }
  }
}
