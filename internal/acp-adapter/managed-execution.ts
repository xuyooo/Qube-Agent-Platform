import { createHash, randomUUID } from 'node:crypto'
import type { McpServer } from '@agentclientprotocol/sdk'
import * as E from '../types/managed-execution.js'
import type { AgentBridge } from './acp-bridge.js'
import { acpBridgeSessionId, managedAcpBindings } from './managed-bindings.js'
import { managedRuntimeIdentity } from './managed-security.js'

export class RuntimeError extends Error {
  constructor(readonly detail: E.ManagedExecutionError) {
    super(detail.code)
  }
}
function reject(status: E.ManagedExecutionError['status'], code: E.ManagedExecutionError['code']): never {
  throw new RuntimeError(E.ManagedExecutionErrorSchema.parse({ status, code, message: code }))
}

type RuntimeName = Exclude<E.ManagedRuntimeCapabilities['runtime'], 'claude-code'>
type Entry = {
  fingerprint: string
  fact: E.RuntimeExecutionFact
  stop: boolean
  prompt?: { bridge: AgentBridge; sessionId: string }
}

interface ManagedConfig {
  runtime: RuntimeName
  workspaceDir: string
  workspaceId?: string
  cpUrl?: string
  mcpInLaunch: boolean
  loadMcpServers(): McpServer[]
  ordinaryOwns(sessionId: string): boolean
  bridgeReady(): boolean
  openBridge(sessionId: string, credential: string): Promise<AgentBridge>
  recordUsage?(sessionId: string, usage: unknown): void
}

const terminal = (fact: E.RuntimeExecutionFact) =>
  E.TERMINAL_EXECUTION_STATUSES.some(status => fact.status === status)

export function createManagedAcp(config: ManagedConfig) {
  const identity = managedRuntimeIdentity(config.workspaceId)
  const bindings = managedAcpBindings(config.workspaceDir, config.runtime)
  const entries = new Map<string, Entry>()
  const live = new Map<string, Entry>()
  const executions = new Set<string>()
  const fences = new Set<string>()
  const receipts = new Map<string, string>()

  const snapshot = (entry: Entry) => structuredClone(entry.fact)

  function target(input: E.RuntimeTarget) {
    if (!identity.configured) reject(503, 'capability_unavailable')
    if (input.expected_runtime_instance_id !== identity.instanceId) reject(412, 'runtime_instance_mismatch')
  }

  function publish(entry: Entry, patch: Partial<Pick<E.RuntimeExecutionFact, 'status' | 'result' | 'usage' | 'failure'>>) {
    if (terminal(entry.fact)) return
    const patchStatus = patch.status ?? entry.fact.status
    const ended = E.TERMINAL_EXECUTION_STATUSES.some(status => status === patchStatus)
    const status = entry.stop && !ended ? 'unknown' : patchStatus
    const now = new Date().toISOString()
    entry.fact = E.RuntimeExecutionFactSchema.parse({
      ...entry.fact, ...patch, status, seq: entry.fact.seq + 1,
      last_event_at: now, ended_at: ended ? now : null,
    })
    const sessionId = entry.fact.session_id
    if (ended && sessionId) {
      const storageId = acpBridgeSessionId(sessionId)
      if (live.get(storageId) === entry) live.delete(storageId)
    }
  }

  function sessionMcpServers(credential: string): McpServer[] {
    if (config.mcpInLaunch) return []
    const servers = config.loadMcpServers()
    const platform = servers.find(server => server.name === 'tos-platform')
    if (!config.cpUrl || !platform || !('type' in platform) || platform.type !== 'http') {
      reject(503, 'capability_unavailable')
    }
    const headers = platform.headers.filter(({ name }) => name.toLowerCase() !== 'x-session-token')
    if (!headers.some(({ name, value }) => name.toLowerCase() === 'authorization' && value.startsWith('Bearer '))) {
      reject(503, 'capability_unavailable')
    }
    return servers.map(server => server === platform
      ? { ...platform, url: `${config.cpUrl?.replace(/\/+$/, '')}/mcp`,
          headers: [...headers, { name: 'X-Session-Token', value: credential }] }
      : server)
  }

  async function run(
    entry: Entry, sessionId: string, input: E.RuntimeDispatchInput,
    binding: ReturnType<typeof bindings.read>, mcpServers: McpServer[], credential: string,
  ) {
    const storageSessionId = acpBridgeSessionId(sessionId)
    let bridge: AgentBridge | undefined
    let sent = false
    let stopped = false
    try {
      bridge = await config.openBridge(storageSessionId, credential)
      if (!bridge.settleManaged) throw new Error('Managed process lifecycle unavailable')
      if (entry.stop) {
        const settled = await bridge.settleManaged()
        stopped = true
        publish(entry, { status: settled ? 'interrupted' : 'unknown' })
        return
      }

      const nativeSessionId = binding
        ? await bridge.loadSession(binding.nativeSessionId, { mcpServers })
        : await bridge.createSession({ mcpServers })
      if (binding && binding.nativeSessionId !== nativeSessionId) {
        throw new Error('ACP resumed a different native session')
      }
      if (!binding) {
        bindings.create(sessionId, {
          nativeSessionId, ownerId: input.owner.owner_id, ownerRef: input.owner.owner_ref,
        })
      }
      if (entry.stop) {
        const settled = await bridge.settleManaged()
        stopped = true
        publish(entry, { status: settled ? 'interrupted' : 'unknown' })
        return
      }
      let answer = ''
      bridge.registerHandler(nativeSessionId, {
        onUpdate(event) {
          if (event.sessionUpdate === 'agent_message_chunk' && event.content.type === 'text') {
            answer += event.content.text
          }
          publish(entry, {})
        },
        async onPermissionRequest(request) {
          const allow = request.options.find(option => option.kind === 'allow_once')
          return entry.stop || !allow
            ? { outcome: { outcome: 'cancelled' } }
            : { outcome: { outcome: 'selected', optionId: allow.optionId } }
        },
      })
      entry.prompt = { bridge, sessionId: nativeSessionId }
      publish(entry, { status: 'running' })
      sent = true
      const result = await bridge.prompt(nativeSessionId, input.prompt)
      entry.prompt = undefined
      bridge.unregisterHandler(nativeSessionId)
      const settled = await bridge.settleManaged()
      stopped = true
      if (!settled) {
        publish(entry, { status: 'unknown' })
        return
      }
      try { config.recordUsage?.(storageSessionId, result.usage) } catch { /* optional accounting */ }
      const inputTokens = result.usage?.inputTokens
      const outputTokens = result.usage?.outputTokens
      const status = result.stopReason === 'cancelled' ? 'interrupted'
        : result.stopReason === 'end_turn' ? 'succeeded' : 'failed'
      publish(entry, {
        status,
        failure: status === 'failed' ? {
          code: 'acp_prompt_stopped', message: 'ACP did not complete the prompt',
          retryable: false, definitely_not_sent: false,
        } : null,
        result: answer || null,
        usage: typeof inputTokens === 'number' && Number.isSafeInteger(inputTokens) && inputTokens >= 0 &&
          typeof outputTokens === 'number' && Number.isSafeInteger(outputTokens) && outputTokens >= 0
          ? { input_tokens: inputTokens, output_tokens: outputTokens } : null,
      })
    } catch {
      // A rejected prompt or a disappeared worker cannot prove that it did not run.
      let settled = !bridge
      if (bridge?.settleManaged && !stopped) {
        settled = await bridge.settleManaged().catch(() => false)
        stopped = true
      }
      publish(entry, {
        status: sent || !settled ? 'unknown' : entry.stop ? 'interrupted' : 'failed',
        failure: entry.stop ? null : {
          code: 'acp_turn_unconfirmed', message: 'ACP turn could not be confirmed',
          retryable: false, definitely_not_sent: !sent,
        },
      })
    } finally {
      entry.prompt = undefined
      if (bridge && !stopped) bridge.destroy()
    }
  }

  function dispatch(input: E.RuntimeDispatchInput, credential: string): Promise<E.RuntimeExecutionFact> {
    if (input.workspace_id !== identity.workspaceId) reject(404, 'not_found')
    target(input)
    const fingerprint = createHash('sha256').update(JSON.stringify([
      input.execution_id, input.workspace_id, input.session_id, input.prompt,
      input.caller.actor_id, input.caller.service_id, input.owner.owner_id, input.owner.owner_ref,
    ])).digest('hex')
    const existing = entries.get(input.dispatch_key)
    if (existing) {
      if (existing.fingerprint !== fingerprint) reject(409, 'dispatch_conflict')
      return Promise.resolve(snapshot(existing))
    }
    if (fences.has(input.dispatch_key) || executions.has(input.execution_id)) reject(409, 'execution_conflict')
    if (!credential || !config.bridgeReady() || process.platform !== 'linux') reject(503, 'capability_unavailable')

    const sessionId = input.session_id ?? randomUUID()
    const storageSessionId = acpBridgeSessionId(sessionId)
    if (live.has(storageSessionId) || config.ordinaryOwns(sessionId) || config.ordinaryOwns(storageSessionId)) {
      reject(409, 'session_owned')
    }
    const binding = bindings.read(sessionId)
    if (binding && (binding.ownerId !== input.owner.owner_id || binding.ownerRef !== input.owner.owner_ref)) {
      reject(409, 'session_owned')
    }
    if (binding && config.ordinaryOwns(binding.nativeSessionId)) reject(409, 'session_owned')
    const mcpServers = sessionMcpServers(credential)
    const now = new Date().toISOString()
    const entry: Entry = {
      fingerprint, stop: false,
      fact: {
        execution_id: input.execution_id, dispatch_key: input.dispatch_key,
        runtime_instance_id: identity.instanceId, session_id: sessionId,
        status: 'starting', seq: 0, result: null, failure: null, usage: null,
        started_at: now, ended_at: null, last_event_at: now,
      },
    }
    entries.set(input.dispatch_key, entry)
    executions.add(input.execution_id)
    live.set(storageSessionId, entry)
    const accepted = snapshot(entry)
    void run(entry, sessionId, input, binding, mcpServers, credential)
    return Promise.resolve(accepted)
  }

  const port: Omit<E.ManagedRuntimePort, 'dispatch'> = {
    async capabilities() {
      if (!identity.configured || !config.bridgeReady() || process.platform !== 'linux') {
        reject(503, 'capability_unavailable')
      }
      return {
        runtime: config.runtime, runtime_instance_id: identity.instanceId, protocol_major: 1,
        dispatch_deduplication: true, execution_lookup: true, atomic_fence: true, targeted_interrupt: true,
      }
    },
    async lookup(input) {
      target(input)
      const entry = entries.get(input.dispatch_key)
      return entry ? { outcome: 'found', execution: snapshot(entry) } : { outcome: 'not_found', authoritative: false }
    },
    async fence(input) {
      target(input)
      const entry = entries.get(input.dispatch_key)
      if (entry) return { outcome: 'accepted', execution: snapshot(entry) }
      fences.add(input.dispatch_key)
      return { outcome: 'fenced', dispatch_key: input.dispatch_key, runtime_instance_id: identity.instanceId }
    },
    async interrupt(input) {
      target(input)
      const fingerprint = JSON.stringify([input.execution_id, input.dispatch_key])
      const prior = receipts.get(input.request_id)
      if (prior !== undefined && prior !== fingerprint) reject(409, 'request_conflict')
      receipts.set(input.request_id, fingerprint)
      const entry = entries.get(input.dispatch_key)
      if (!entry) return { outcome: fences.has(input.dispatch_key) ? 'fenced' : 'unknown' }
      if (entry.fact.execution_id !== input.execution_id) return { outcome: 'execution_mismatch' }
      if (terminal(entry.fact)) {
        return E.RuntimeInterruptOutcomeSchema.parse({ outcome: 'ended', execution: snapshot(entry) })
      }
      if (!entry.stop) {
        entry.stop = true
        publish(entry, { status: 'unknown' })
        const prompt = entry.prompt
        if (prompt) void prompt.bridge.cancel(prompt.sessionId).catch(() => {})
      }
      return { outcome: 'delivered', execution: snapshot(entry) }
    },
  }

  return {
    identity, port, dispatch,
    owns(sessionId: string) { return live.has(acpBridgeSessionId(sessionId)) || live.has(sessionId) || bindings.owns(sessionId) },
    activeCount() { return live.size },
  }
}
export type ManagedAcp = ReturnType<typeof createManagedAcp>
