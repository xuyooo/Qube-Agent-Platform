import { createHash, randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { TEAMWORK_MOUNT_ROOT } from '../../../../internal/types/mount-probe.js'
import * as C from '../../contracts/index.js'
import { fail } from '../authz.js'
import type { AfsPort, Clock, QueuePort, Repos } from '../ports.js'

export interface ResourceDependencies {
  repos: Repos
  afs: AfsPort
  clock: Clock
  queue: QueuePort
  /** Authenticated host/job scope, fixed for this factory's lifetime. */
  ownerId: string
  /** Scope a member manager to one already authorized workspace. */
  workspaceId?: string
  /** Transport bound and durable lease, default 30 seconds. */
  timeoutMs?: number
}
export const actor = { id: 'teamwork', kind: 'system' as const }
export const hash = (text: string) => createHash('sha256').update(text).digest('hex')
export const scope = (id: string) => `teamwork:resource:${id}`
export const resourceRoot = (ownerId: string, taskId: string) =>
  `${TEAMWORK_MOUNT_ROOT}/tw-${hash(JSON.stringify([ownerId, taskId])).slice(0, 32)}`
export const resourceRunPath = (root: string, runId: string) => `${root}/runs/${hash(runId)}`
export const unsettled = (r: C.Resource) =>
  ['creating', 'mutating', 'releasing', 'uncertain', 'resolved'].includes(r.state)
export const current = (rows: C.Resource[]) =>
  rows.filter((r) => !r.replaced_by && r.state !== 'orphan')
export const same = isDeepStrictEqual
export const observationInput = (o: C.AfsOperation, externalId = o.external_id) => ({
  owner_id: o.owner_id,
  task_id: o.task_id,
  resource_id: o.resource_id,
  workspace_id: o.workspace_id,
  external_id: externalId,
  path: o.path,
})
export function outcome(rows: C.Resource[], state?: C.ResourceOutcome['state']): C.ResourceOutcome {
  return {
    resources: rows,
    evidence: null,
    state:
      state ??
      (rows.some((r) => ['uncertain', 'resolved'].includes(r.state))
        ? 'uncertain'
        : rows.some((r) => r.state === 'failed')
          ? 'blocked'
          : !rows.length || rows.some((r) => unsettled(r) || r.state === 'pending')
            ? 'pending'
            : 'ready'),
  }
}
export function storage(deps: ResourceDependencies) {
  const { repos, clock, queue, ownerId } = deps
  const timeoutMs = deps.timeoutMs ?? 30_000
  if (!ownerId || !Number.isSafeInteger(timeoutMs) || timeoutMs <= 0)
    throw new Error('Trusted owner and positive timeout required')
  const now = () => clock.now().toISOString()
  const fresh = (timestamp: string, since: string) =>
    Date.parse(timestamp) >= Date.parse(since) && Date.parse(timestamp) <= clock.now().getTime()
  async function task(tx: C.Tx, id: string) {
    const value = await repos.getTask(tx, id, ownerId, true)
    if (!value) fail('not_found', 'Task not found')
    return value
  }
  const workspace = (t: C.Task) => deps.workspaceId ?? t.coordinator_id
  async function rows(tx: C.Tx, t: C.Task) {
    const values = current(await repos.resources(tx, t.id)).filter(
      (r) => r.workspace_id === workspace(t),
    )
    if (values.length > 1 || values.some((r) => r.type !== 'mount'))
      fail('invalid_transition', 'Workspace resource binding mismatch')
    return values
  }
  async function record(
    tx: C.Tx,
    r: C.Resource,
    key: string,
    response: C.CommandRecord['response'],
  ) {
    const value: C.CommandRecord = {
      scope_key: scope(r.id),
      request_id: key,
      actor,
      status: 'accepted',
      response,
      payload_hash: hash(JSON.stringify(response)),
      created_at: now(),
      completed_at: now(),
    }
    if (await repos.claimCommand(tx, value)) return true
    const old = await repos.getCommand(tx, scope(r.id), key)
    if (!old || !same(old.response, response))
      fail('version_conflict', 'Immutable resource record changed')
    return false
  }
  async function operation(tx: C.Tx, t: C.Task, r: C.Resource) {
    if (!r.op_id) fail('invalid_transition', 'Resource has no operation')
    const saved = await repos.getCommand(tx, scope(r.id), `operation:${r.op_id}`)
    const o = C.AfsOperationSchema.parse(saved?.response)
    if (
      o.owner_id !== ownerId ||
      o.task_id !== t.id ||
      o.resource_id !== r.id ||
      o.workspace_id !== r.workspace_id ||
      o.op_id !== r.op_id ||
      o.op_attempt !== r.op_attempt ||
      o.operation !== r.operation ||
      o.path !== resourceRoot(ownerId, t.id) ||
      (o.operation !== 'create' && o.external_id !== r.external_id)
    )
      fail('invalid_transition', 'Persisted operation binding mismatch')
    return o
  }
  async function save(tx: C.Tx, t: C.Task, r: C.Resource, patch: Partial<C.Resource>) {
    const next = C.ResourceSchema.parse({
      ...r,
      ...patch,
      version: r.version + 1,
      updated_at: now(),
    })
    if (!(await repos.saveResource(tx, next, r.op_id, r.version)))
      fail('version_conflict', 'Resource changed')
    await repos.appendEvent(tx, {
      task_id: t.id,
      kind: 'resource_changed',
      actor,
      payload: {
        resource_id: next.id,
        version: next.version,
        state: next.state,
        op_id: next.op_id,
      },
      dedupe_key: `resource:${next.id}:${next.version}`,
      created_at: now(),
    })
    await queue.enqueue(tx, {
      task_id: t.id,
      owner_id: ownerId,
      reason: 'resource',
      dedupe_key: `resource:${next.id}:${next.version}`,
      not_before: next.lease_until,
    })
    return next
  }
  async function intent(tx: C.Tx, t: C.Task, r: C.Resource, action: C.AfsOperation['operation']) {
    if (unsettled(r)) fail('invalid_transition', 'Unsettled operation retains its target')
    if (r.op_attempt >= 2147483647)
      fail('invalid_transition', 'Resource operation counter exhausted')
    const o = C.AfsOperationSchema.parse({
      owner_id: ownerId,
      task_id: t.id,
      resource_id: r.id,
      workspace_id: r.workspace_id,
      external_id: r.external_id,
      path: resourceRoot(ownerId, t.id),
      op_id: randomUUID(),
      op_attempt: r.op_attempt + 1,
      operation: action,
    })
    await record(tx, r, `operation:${o.op_id}`, o)
    const resource = await save(tx, t, r, {
      state:
        action === 'create'
          ? 'creating'
          : ['unmount', 'revoke'].includes(action)
            ? 'releasing'
            : 'mutating',
      operation: action,
      op_id: o.op_id,
      op_attempt: o.op_attempt,
      lease_until: new Date(clock.now().getTime() + timeoutMs).toISOString(),
      error: null,
      evidence: null,
    })
    return { resource, operation: o }
  }
  async function bounded<T>(work: () => Promise<T>): Promise<T | null> {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await Promise.race([
        Promise.resolve().then(work),
        new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), timeoutMs)
        }),
      ])
    } catch {
      return null
    } finally {
      clearTimeout(timer)
    }
  }
  return {
    repos,
    ownerId,
    now,
    task,
    workspace,
    rows,
    record,
    operation,
    save,
    intent,
    bounded,
    fresh,
  }
}
export type Storage = ReturnType<typeof storage>
