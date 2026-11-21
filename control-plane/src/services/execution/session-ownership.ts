import {
  ManagedSessionBindingSchema, type ManagedSessionBinding,
} from '../../../../../internal/types/managed-session.js'
import type { ExecutionTx } from './types.js'

/** Trusted Core/P2 lookup, not a user-facing read API. Normal authorization
 * precedes this call. Ownership is immutable: prepare never converts an existing
 * ordinary Session. The active execution is only a snapshot, NOT admission.
 * Use ExecutionPort for managed operations. A caller needing additional locks
 * must preserve execution-before-session order, not lock Session then Execution.
 * null means an existing ordinary Session; missing sessions remain distinct.
 */
export async function readSessionOwnership(
  tx: ExecutionTx, sessionId: string,
): Promise<{ exists: false } | { exists: true; binding: ManagedSessionBinding | null }> {
  const { rows } = await tx.query<{
    id: string; workspace_id: string; owner_id: string | null; owner_ref: string | null;
    active_execution_id: string | null; binding_created_at: Date | null;
  }>(`SELECT s.id,s.workspace_id,m.owner_id,m.owner_ref,m.active_execution_id,
      m.created_at AS binding_created_at FROM sessions s
      LEFT JOIN managed_sessions m ON m.session_id=s.id WHERE s.id=$1`, [sessionId])
  const row = rows[0]
  if (!row) return { exists: false }
  if (!row.owner_id) return { exists: true, binding: null }
  return {
    exists: true,
    binding: ManagedSessionBindingSchema.parse({
      session_id: row.id, workspace_id: row.workspace_id, turn_owner: 'orchestrator',
      owner: { owner_id: row.owner_id, owner_ref: row.owner_ref },
      execution_id: row.active_execution_id,
      created_at: row.binding_created_at?.toISOString(),
    }),
  }
}
