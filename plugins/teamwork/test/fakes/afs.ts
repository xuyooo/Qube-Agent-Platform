import {
  type AfsObservation,
  type AfsOperation,
  AfsOperationSchema,
  type AfsOutcome,
} from '../../contracts/index.js'
import type { AfsPort, Clock } from '../../server/ports.js'
import { FakeClock } from './clock.js'
import { Script, deferred } from './control.js'

/** Physical observations only. Resource leases and uncertain recovery belong to T3. */
export class FakeAfs implements AfsPort {
  readonly executeScript = new Script<[AfsOperation], AfsOutcome>((input) => this.apply(input))
  readonly probeScript = new Script<[Parameters<AfsPort['probe']>[0]], AfsObservation>((input) =>
    this.observe(input),
  )
  private observations = new Map<string, AfsObservation>()
  private revoked = new Set<string>()
  private invalidOperations = new Set<string>()
  private gates = new Map<string, ReturnType<typeof deferred<void>>>()
  constructor(readonly clock: Clock = new FakeClock()) {}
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
  invalidateOperation(opId: string) {
    this.invalidOperations.add(opId)
  }
  hold(opId: string) {
    const gate = deferred<void>()
    this.gates.set(opId, gate)
    return gate
  }
  async execute(input: AfsOperation): Promise<AfsOutcome> {
    const parsed = AfsOperationSchema.parse(input)
    const gate = this.gates.get(input.op_id)
    if (gate) {
      await gate.promise
      this.gates.delete(input.op_id)
    }
    return this.executeScript.invoke(parsed)
  }
  probe(input: Parameters<AfsPort['probe']>[0]): Promise<AfsObservation> {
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
    if (this.revoked.has(input.resource_id) || this.invalidOperations.has(input.op_id))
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
