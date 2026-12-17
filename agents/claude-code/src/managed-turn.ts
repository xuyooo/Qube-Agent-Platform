import { randomUUID } from 'node:crypto'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { getSessionInfo, query, type Query, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import type { RuntimeExecutionFact } from '../../../internal/types/managed-execution.js'
import { claudeCodeExecutable } from './agent.js'
import { WORKSPACE_DIR, applyProviderEnv, getMaxTurns, loadRuntimeConfig } from './config.js'
import { openManagedMcp } from './managed-mcp.js'
import { safeChildEnvironment } from './managed-security.js'
import { spawnRuntimeProcess } from './runtime-process.js'

type Patch = Partial<Pick<RuntimeExecutionFact, 'status' | 'result' | 'usage' | 'failure'>>
export interface PendingQuestion {
  requestId: string
  questions: unknown[]
  answer(answers: Record<string, string>): boolean
  cancel(): void
}

/** One object per accepted execution. No Session lookup in interrupt/respond. */
export class ManagedTurn {
  private controller = new AbortController()
  private stream: Query | undefined
  private cancelled = false
  private finished = false
  private releaseInput: (() => void) | undefined
  pending: PendingQuestion | undefined

  constructor(
    private readonly prompt: string,
    private readonly sessionId: string,
    private readonly update: (patch: Patch) => void,
  ) {}

  interrupt(): void {
    if (this.finished || this.cancelled) return
    this.cancelled = true
    this.pending?.cancel()
    // SDK interrupt targets this Query and lets the idle/exit path prove stop.
    // An ACK is never converted into a terminal fact here.
    if (this.stream) void this.stream.interrupt().catch(() => {})
  }

  async run(sessionToken: string): Promise<void> {
    let mcp: Awaited<ReturnType<typeof openManagedMcp>> | undefined
    let child: ChildProcessWithoutNullStreams | undefined
    let closed: Promise<{ code: number | null; signal: NodeJS.Signals | null }> | undefined
    let enteredSdk = false
    let idle = false
    let hasResult = false
    let failedResult = false
    let identityValid = true
    let streamEnded = false
    const tasks = new Set<string>()
    try {
      const previous = await getSessionInfo(this.sessionId, { dir: WORKSPACE_DIR })
      mcp = await openManagedMcp(sessionToken)
      if (this.cancelled) {
        this.update({ status: 'interrupted' })
        return
      }
      const rc = loadRuntimeConfig()
      if (rc) applyProviderEnv(rc)
      const inputDone = new Promise<void>((resolve) => { this.releaseInput = resolve })
      const user: SDKUserMessage = {
        type: 'user', session_id: this.sessionId, parent_tool_use_id: null,
        message: { role: 'user', content: this.prompt },
      }
      const prompt = (async function* () { yield user; await inputDone })()
      enteredSdk = true
      this.stream = query({ prompt, options: {
        model: rc?.model || process.env.ANTHROPIC_MODEL,
        pathToClaudeCodeExecutable: claudeCodeExecutable,
        ...(previous ? { resume: this.sessionId } : { sessionId: this.sessionId }),
        cwd: WORKSPACE_DIR, maxTurns: getMaxTurns(),
        systemPrompt: { type: 'preset', preset: 'claude_code' },
        settingSources: ['user', 'project'], permissionMode: 'default',
        disallowedTools: ['WebSearch', 'WebFetch'], mcpServers: mcp.servers,
        includePartialMessages: true, abortController: this.controller,
        env: { ...safeChildEnvironment(process.env), CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: '1' },
        // Never relay SDK stderr, which can contain prompts or MCP configuration.
        stderr: () => {},
        spawnClaudeCodeProcess: (options) => {
          if (child) throw new Error('Duplicate process for execution')
          child = spawnRuntimeProcess(options)
          child.stderr.resume()
          closed = new Promise((resolve) => {
            child?.once('close', (code, signal) => resolve({ code, signal }))
          })
          return child
        },
        canUseTool: async (toolName, input, { signal }) => {
          if (this.cancelled) return { behavior: 'deny', message: 'Execution interrupted' }
          if (toolName !== 'AskUserQuestion') return { behavior: 'allow', updatedInput: input }
          if (this.pending) return { behavior: 'deny', message: 'Another question is pending' }
          return new Promise((resolve) => {
            const requestId = randomUUID()
            const clear = () => {
              signal.removeEventListener('abort', abort)
              if (this.pending?.requestId === requestId) this.pending = undefined
            }
            const abort = () => { clear(); resolve({ behavior: 'deny', message: 'Question cancelled' }) }
            this.pending = {
              requestId,
              questions: Array.isArray(input.questions) ? input.questions : [],
              cancel: abort,
              answer: (answers) => {
                if (signal.aborted || this.cancelled || this.finished || this.pending?.requestId !== requestId) return false
                clear()
                this.update({ status: 'running' })
                resolve({ behavior: 'allow', updatedInput: { ...input, answers } })
                return true
              },
            }
            signal.addEventListener('abort', abort, { once: true })
            if (signal.aborted) abort()
            else this.update({ status: 'waiting_input' })
          })
        },
      } })
      for await (const message of this.stream) {
        if ('session_id' in message && message.session_id !== this.sessionId) {
          identityValid = false
          this.controller.abort()
          throw new Error('SDK Session mismatch')
        }
        if (message.type === 'system' && message.subtype === 'init') this.update({ status: 'running' })
        if (message.type === 'system' && message.subtype === 'task_started') tasks.add(message.task_id)
        if (message.type === 'system' && message.subtype === 'task_notification') tasks.delete(message.task_id)
        if (message.type === 'result') {
          hasResult = true
          idle = false
          failedResult ||= message.subtype !== 'success'
          const usage = message.usage
          this.update({
            result: message.subtype === 'success' ? message.result : null,
            usage: Number.isSafeInteger(usage.input_tokens) && usage.input_tokens >= 0 &&
              Number.isSafeInteger(usage.output_tokens) && usage.output_tokens >= 0
              ? { input_tokens: usage.input_tokens, output_tokens: usage.output_tokens } : null,
          })
        }
        if (message.type === 'system' && message.subtype === 'session_state_changed') {
          idle = message.state === 'idle'
        }
        if (idle && tasks.size === 0 && (hasResult || this.cancelled)) this.releaseInput?.()
      }
      streamEnded = true
      const exit = closed ? await closed : undefined
      if (identityValid && idle && (hasResult || this.cancelled) && tasks.size === 0 && exit?.code === 0 && exit.signal === null) {
        this.update({ status: this.cancelled ? 'interrupted' : failedResult ? 'failed' : 'succeeded',
          failure: !this.cancelled && failedResult ? {
            code: 'sdk_result_failed', message: 'SDK reported a failed result', retryable: false, definitely_not_sent: false,
          } : null })
      } else this.update({ status: 'unknown' })
    } catch {
      // Exceptions/aborts can leave descendants alive. Do not infer stop from an
      // iterator rejection, process.kill(), a signal, or a transport error.
      this.update({ status: enteredSdk ? 'unknown' : this.cancelled ? 'interrupted' : 'failed',
        failure: this.cancelled ? null : { code: 'sdk_execution_unconfirmed',
          message: 'SDK execution could not be confirmed', retryable: false, definitely_not_sent: !enteredSdk } })
    } finally {
      this.finished = true
      this.pending?.cancel()
      this.releaseInput?.()
      if (!streamEnded && enteredSdk) this.controller.abort()
      mcp?.close()
    }
  }
}
