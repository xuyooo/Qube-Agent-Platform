import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import type { PgBoss } from 'pg-boss'
import { defaultCfg, builtinReplicaAddress } from '../../internal/k8s-provider'
import * as E from '../../internal/types/managed-execution.js'
import { isTeamworkRuntimeKey, teamworkRuntimeBearer } from '../../internal/types/teamwork-runtime-key.js'
import { getRemoteProxyPort } from './lib/remote-proxy'
import type { JwtPayload } from './services/auth'
import { pool } from './services/db/pool'
import { createManagedRuntimeTransport } from './services/execution/runtime-http'
import { createManagedAfsTransport } from './services/teamwork-afs'
import { createTeamworkAssembly } from './teamwork-assembly'

type Placement = Parameters<typeof createManagedRuntimeTransport>[0]
type Candidate = { workspace_id: string; environment_id: string; is_builtin: boolean }

let teamwork: Awaited<ReturnType<typeof createTeamworkAssembly>> | undefined

export async function startTeamwork(boss: PgBoss): Promise<void> {
  const keysFile = process.env.TEAMWORK_RUNTIME_KEYS_FILE
  if (!keysFile) return
  const raw: unknown = JSON.parse(await readFile(keysFile, 'utf8'))
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Invalid Teamwork Runtime keys')
  const keys = new Map<string, string>()
  for (const [id, key] of Object.entries(raw)) {
    if (!id || !isTeamworkRuntimeKey(key)) throw new Error('Invalid Teamwork environment Runtime key')
    keys.set(id, key)
  }
  if (!keys.size) throw new Error('No Teamwork Runtime keys configured')

  const select = async (workspaceId: string): Promise<Placement | null> => {
    const { rows } = await pool.query<Candidate>(
      `SELECT p.workspace_id,p.environment_id,e.is_builtin
         FROM workspace_placements p JOIN environments e ON e.id=p.environment_id
         JOIN workspaces w ON w.id=p.workspace_id
        WHERE p.workspace_id=$1 AND w.status='running' AND p.desired_phase='running'
          AND p.spec->>'runtimeMode'='static'`,
      [workspaceId],
    )
    const candidate = rows[0]
    if (!candidate) return null
    const key = keys.get(candidate.environment_id)
    if (!key) return null
    const proxyPort = candidate.is_builtin ? null : getRemoteProxyPort(workspaceId)
    if (!candidate.is_builtin && !proxyPort) return null
    const url = candidate.is_builtin
      ? builtinReplicaAddress(defaultCfg, workspaceId)
      : 'http://127.0.0.1:' + proxyPort
    const bearer = teamworkRuntimeBearer(key, workspaceId)
    try {
      const response = await fetch(new URL(E.MANAGED_RUNTIME_ROUTES.capabilities.path, url), {
        headers: { Authorization: 'Bearer ' + bearer },
        redirect: 'error',
        signal: AbortSignal.timeout(5_000),
      })
      if (!response.ok) return null
      const capability = E.ManagedRuntimeCapabilitiesSchema.parse(await response.json())
      return { url, bearer, workspaceId, instanceId: capability.runtime_instance_id, runtime: capability.runtime }
    } catch {
      return null
    }
  }

  const lookup = async (workspaceId: string, instanceId: string) => {
    const placement = await select(workspaceId)
    return placement?.instanceId === instanceId ? placement : null
  }

  teamwork = await createTeamworkAssembly({
    pool, boss, environmentIds: [...keys.keys()], managedAfs: createManagedAfsTransport(),
    runtime: {
      select, lookup,
      async list() {
        const { rows } = await pool.query<{ workspace_id: string }>(
          `SELECT DISTINCT ON (p.spec->>'agentType') p.workspace_id
             FROM workspace_placements p JOIN workspaces w ON w.id=p.workspace_id
            WHERE p.environment_id=ANY($1) AND p.desired_phase='running' AND w.status='running'
              AND p.spec->>'runtimeMode'='static'
            ORDER BY p.spec->>'agentType', p.workspace_id`,
          [[...keys.keys()]],
        )
        const results = await Promise.all(rows.map(row => select(row.workspace_id)))
        return results.filter(placement => placement !== null)
      },
    },
    async verifyResolution(execution, input) {
      if (!execution.runtime_instance_id || !execution.session_id) return false
      const placement = await lookup(execution.workspace_id, execution.runtime_instance_id)
      if (!placement) return false
      try {
        const result = await createManagedRuntimeTransport(placement).port.lookup({
          dispatch_key: execution.dispatch_key,
          expected_runtime_instance_id: placement.instanceId,
        })
        if (result.outcome !== 'found') return false
        const fact = result.execution
        return fact.execution_id === execution.id && fact.dispatch_key === execution.dispatch_key &&
          fact.runtime_instance_id === execution.runtime_instance_id && fact.session_id === execution.session_id &&
          fact.status === input.resolution.outcome && fact.seq >= input.expected_seq && fact.ended_at !== null
      } catch {
        return false
      }
    },
    onBackgroundError(error) {
      console.error('[Teamwork] background operation failed', error instanceof Error ? error.name : 'Error')
    },
    templateUrl: pathToFileURL(path.resolve(process.cwd(), 'teamwork/coordinator.json')),
  })
}

export function serveTeamwork(request: Request, user: JwtPayload): Promise<Response> | Response {
  return teamwork?.fetch(request, user) ?? Response.json({ code: 'unavailable' }, { status: 503 })
}

export async function stopTeamwork(): Promise<void> {
  const registration = teamwork
  teamwork = undefined
  await registration?.stop()
}
