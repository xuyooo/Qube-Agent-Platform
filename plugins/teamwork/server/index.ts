import type { Pool } from 'pg'
import type {
  McpScopeRegistration,
  McpScopeRegistry,
  PluginGuardRegistry,
} from '../../../internal/types/plugin-extensions.js'
import {
  type TeamworkBoss,
  createTeamworkWorkers,
  prepareTeamworkQueues,
} from '../worker/register.js'
import { authorize } from './authz.js'
import { createCapabilities } from './capabilities.js'
import { type CommandDependencies, type Commands, createCommands } from './commands.js'
import { createQueue, createRepos } from './db/index.js'
import { createDeliveries } from './deliveries.js'
import { type InternalRouteDependencies, createInternalRoutes } from './internal-routes.js'
import { type LifecycleDependencies, createLifecycleGuard } from './lifecycle.js'
import { createPluginCommands } from './plugin-commands.js'
import { createPluginGuard } from './plugin-guard.js'
import type { AgentCommands } from './ports.js'
import { createProtocolChecker } from './protocol.js'
import { type CoordinatorDependencies, createCoordinatorFactory } from './reconcile/factory.js'
import { type RouteDependencies, createRoutes } from './routes.js'
import { createTeamworkScope } from './scope-resolver.js'
import { createStateMachine } from './state-machine.js'
import { loadWorkflowTemplate } from './templates.js'
import { createMemberTools } from './tools-members.js'
import type { TeamworkToolServer } from './tools.js'

export interface TeamworkDependencies<TServer extends TeamworkToolServer> {
  /** Host migrates first and starts boss. Both must use the same database;
   * D1 creates all transactions from this pool and sends through tx.db. */
  pool: Pick<Pool, 'connect'>
  boss: TeamworkBoss
  clock: CoordinatorDependencies['clock']
  execution: CoordinatorDependencies['execution']
  afs: CoordinatorDependencies['afs']
  authorizeAssignees?: CoordinatorDependencies['authorizeAssignees']
  listAssignees?: CoordinatorDependencies['listAssignees']
  resolveTarget: CoordinatorDependencies['resolveTarget']
  /** Host-authenticated owner/admin scope; never body/query owner or actor.
   * CP's JWT sub/role and workspace credentials must be mapped by I1b. */
  authenticate: RouteDependencies['authenticate']
  authorizeWorkspace: CommandDependencies['authorizeWorkspace']
  isAdministrator: LifecycleDependencies['isAdministrator']
  readProtocolMajor: Parameters<typeof createProtocolChecker>[0]['readProtocolMajor']
  /** Real local/remote worker health and supported Runtime capabilities. */
  runtimeStatus: Parameters<typeof createCapabilities>[0]['runtimeStatus']
  /** Host owns transport, disconnect cleanup and durable owner-filtered SSE. */
  events: RouteDependencies['events']
  internal: Pick<InternalRouteDependencies, 'authenticate' | 'loadClaimedJob'>
  mcpScopes: McpScopeRegistry<TServer>
  pluginGuards: PluginGuardRegistry
  /** Packaged JSON by default; bundlers may pass its explicit resource URL.
   * Missing/invalid templates reject registration; no substitute template. */
  templateUrl?: URL
}

/** The single domain assembly entry. It never mounts Host routes, starts a pool
 * or pg-boss, migrates, reads environment variables, or starts consumers.
 * Register once per Host registry pair; await workers.start() explicitly on
 * consumer hosts. P1/P2/A1 and Host authentication remain injected products. */
export async function registerTeamwork<TServer extends TeamworkToolServer>(
  deps: TeamworkDependencies<TServer>,
) {
  const workflow = await loadWorkflowTemplate(deps.templateUrl)
  const repos = createRepos(deps.pool)
  const queue = createQueue(deps.boss)
  const lifecycle = createLifecycleGuard({ repos, isAdministrator: deps.isAdministrator })
  const shared = { repos, queue, lifecycle, clock: deps.clock, execution: deps.execution }
  const coordinator = createCoordinatorFactory({
    ...shared,
    afs: deps.afs,
    resolveTarget: deps.resolveTarget,
    authorizeAssignees: deps.authorizeAssignees,
    listAssignees: deps.listAssignees,
  })
  function forOwner(ownerId: string) {
    const domain = coordinator(ownerId)
    const machine = createStateMachine({ ...shared, ...domain, workflow })
    const commands = createCommands({
      ...shared,
      machine,
      authorizeWorkspace: deps.authorizeWorkspace,
    })
    return { ...domain, machine, commands }
  }
  // Each complete command retains one machine (including its private review
  // receipts). No cross-owner singleton or unbounded tenant cache is needed.
  function ownerCommands(principal: Parameters<Commands['create']>[0]) {
    authorize(principal)
    return forOwner(principal.ownerId).commands
  }
  const commands: Commands = {
    create: (p, input) => ownerCommands(p).create(p, input),
    commands: (p, id, input) => ownerCommands(p).commands(p, id, input),
    inputs: (p, id, input) => ownerCommands(p).inputs(p, id, input),
    respond: (p, id, question, input) => ownerCommands(p).respond(p, id, question, input),
    get: (p, id) => ownerCommands(p).get(p, id),
    list: (p, query) => ownerCommands(p).list(p, query),
    page: (p, id, kind, query) => ownerCommands(p).page(p, id, kind, query),
  }
  // T1 revalidates this authenticated MCP context and RunRef in its write Tx;
  // selecting a factory does not grant authority or impersonate an HTTP owner.
  const agentCommands: AgentCommands = {
    report: (context, input) =>
      forOwner(context.principal.id).machine.agentCommands.report(context, input),
    submitReview: (context, input) =>
      forOwner(context.principal.id).machine.agentCommands.submitReview(context, input),
    registerArtifact: (context, input) =>
      forOwner(context.principal.id).machine.agentCommands.registerArtifact(context, input),
  }
  const pluginCommands = createPluginCommands({ ...shared, isAdministrator: deps.isAdministrator })
  const guard = createPluginGuard({
    repos,
    lifecycle,
    clock: deps.clock,
    isAdministrator: deps.isAdministrator,
  })
  const members = deps.authorizeAssignees
    ? createMemberTools({
        repos,
        queue,
        clock: deps.clock,
        authorizeAssignees: deps.authorizeAssignees,
      })
    : undefined
  const deliveries = createDeliveries(repos, deps.afs)
  const scope: McpScopeRegistration<TServer> = createTeamworkScope({
    repos,
    commands: agentCommands,
    deliveries,
    members,
    listAssignees: deps.listAssignees,
  })
  const routes = createRoutes({
    deliveries,
    commands,
    authenticate: deps.authenticate,
    capabilities: createCapabilities({
      repos,
      runtimeStatus: deps.runtimeStatus,
      members: !!members,
    }),
    checkProtocol: createProtocolChecker({ repos, readProtocolMajor: deps.readProtocolMajor }),
    pluginCommand: pluginCommands.handle,
    events: deps.events,
  })
  const internalRoutes = createInternalRoutes({ ...shared, ...deps.internal, forOwner })
  const workers = createTeamworkWorkers({
    ...shared,
    boss: deps.boss,
    forOwner: (id) => coordinator(id).reconciler,
  })

  // Register only after the packaged template and durable queues are available.
  // Duplicate names fail rather than replace another assembly's protection.
  await prepareTeamworkQueues(deps.boss)
  deps.pluginGuards.register('teamwork', guard)
  try {
    deps.mcpScopes.register(scope)
  } catch (error) {
    if (deps.pluginGuards.get('teamwork') === guard) deps.pluginGuards.unregister('teamwork')
    throw error
  }

  let closed = false
  let closing: Promise<void> | undefined
  return {
    routes,
    internalRoutes,
    workers,
    /** Domain lifecycle commands and the shared Host installation guard. */
    pluginCommands,
    guard,
    async stop(): Promise<void> {
      if (closed) return
      if (closing) return closing
      closing = (async () => {
        await workers.stop()
        // Host first unmounts/drains HTTP, MCP, SSE and internal callbacks. Keep
        // the fail-closed Host guard registered for the registry's lifetime:
        // unregistering it could turn a missing-guard Host path into permission.
        if (deps.mcpScopes.get(scope.name) === scope) deps.mcpScopes.unregister(scope.name)
        closed = true
      })().catch((error) => {
        closing = undefined
        throw error
      })
      return closing
    },
  }
}

export type TeamworkRegistration<TServer extends TeamworkToolServer> = Awaited<
  ReturnType<typeof registerTeamwork<TServer>>
>
