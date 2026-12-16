import { type ReactNode, useCallback, useEffect, useState } from 'react'
import type { HostSessionViewProps } from '../../../../internal/types/plugin-extensions.js'
import type {
  HostSessionView,
  Page,
  TaskCommand,
  TaskDetail,
  TeamworkClient,
  WorkItem,
} from '../../contracts/index.js'
import { TaskFields, readDraft } from '../board/TaskFields.js'
import { useCapabilities } from '../capabilities.js'
import { WorkItemDetail, requestMemberRework } from './work-items/WorkItemDetail.js'

const tabs = {
  overview: '概览',
  workItems: '工作项',
  runs: '执行记录',
  sessions: '会话',
  artifacts: '交付物',
  activity: '活动',
} as const
type Tab = keyof typeof tabs
type PagedTab = Exclude<Tab, 'overview'>
type DetailEntry = Awaited<ReturnType<TeamworkClient[PagedTab]>>['items'][number]
export type ReadSession = (
  taskId: string,
  sessionId: string,
  signal: AbortSignal,
) => Promise<{
  messages: HostSessionViewProps['messages']
  question: HostSessionViewProps['question']
  run_id: string | null
  session_id: string
  workspace_id: string
}>

function getNav() {
  const params = new URLSearchParams(location.search)
  const tab = params.get('tw-tab') ?? 'overview'
  return {
    tab: (Object.hasOwn(tabs, tab) ? tab : 'overview') as Tab,
    session: params.get('tw-session'),
    run: params.get('tw-run'),
  }
}

export function TeamworkDetail({
  taskId,
  client,
  SessionView,
  readSession,
  close,
}: {
  taskId: string
  client: TeamworkClient
  SessionView: HostSessionView
  readSession: ReadSession
  close(): void
}) {
  const [nav, setNav] = useState(getNav)
  const [detail, setDetail] = useState<TaskDetail | null>(null)
  const [page, setPage] = useState<Page<DetailEntry> | null>(null)
  const [session, setSession] = useState<Awaited<ReturnType<ReadSession>> | null>(null)
  const [fault, setFault] = useState<string | null>(null)
  const [stale, setStale] = useState(false)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  const [submittedNote, setSubmittedNote] = useState(false)
  async function addInput() {
    if (!detail || !note.trim() || busy) return
    setBusy(true)
    setFault(null)
    try {
      await client.inputs(taskId, {
        request_id: crypto.randomUUID(),
        expected_version: detail.task.version,
        text: note.trim(),
      })
      setNote('')
      setSubmittedNote(true)
    } catch (error) {
      setFault(error instanceof Error ? error.message : '补充输入失败')
    } finally {
      setBusy(false)
      refresh()
    }
  }
  const [revision, setRevision] = useState(0)
  const capabilities = useCapabilities(client, revision)
  const refresh = useCallback(() => setRevision((value) => value + 1), [])

  function navigate(next: ReturnType<typeof getNav>) {
    const url = new URL(location.href)
    url.searchParams.set('tw-tab', next.tab)
    for (const [key, value] of Object.entries({ 'tw-session': next.session, 'tw-run': next.run })) {
      if (value) url.searchParams.set(key, value)
      else url.searchParams.delete(key)
    }
    history.replaceState(history.state, '', url)
    setPage(null)
    setNav(next)
  }

  useEffect(() => {
    const stop = client.subscribe({
      onEvent: (event) => {
        if (event.task_id === taskId) refresh()
      },
      onConnection: (state) => {
        setStale(state !== 'connected')
        if (state === 'connected') refresh()
      },
    })
    const restore = () => {
      setNav(getNav())
      setPage(null)
    }
    addEventListener('popstate', restore)
    return () => {
      stop()
      removeEventListener('popstate', restore)
    }
  }, [client, taskId, refresh])

  // biome-ignore lint/correctness/useExhaustiveDependencies: Task events invalidate the current detail.
  useEffect(() => {
    let current = true
    client.get(taskId).then(
      (value) => {
        if (current) setDetail(value)
      },
      () => {
        if (current) setFault('无法加载任务详情')
      },
    )
    return () => {
      current = false
    }
  }, [client, taskId, revision])

  function renderRow(item: DetailEntry): ReactNode {
    if ('assignee_id' in item) {
      return (
        <WorkItemDetail
          key={`${item.id}:${item.version}`}
          item={item}
          items={page?.items.filter((row): row is WorkItem => 'assignee_id' in row) ?? []}
          canRequestRework={
            !!detail &&
            ['in_progress', 'blocked'].includes(detail.task.status) &&
            detail.task.control_intent === 'none'
          }
          showRun={(run) => navigate({ tab: 'runs', run, session: null })}
          requestRework={async (reason) => {
            if (!detail) throw new Error('Missing task version')
            await requestMemberRework(client, taskId, detail.task.version, item, reason)
            refresh()
          }}
        />
      )
    }
    if ('attempt' in item) {
      return (
        <>
          <button
            type="button"
            onClick={() => navigate({ tab: 'runs', run: item.id, session: null })}
          >
            {item.kind === 'coordinator' ? '协调员' : '成员'} · 第 {item.attempt} 次
          </button>
          <span>
            {item.status} · {new Date(item.created_at).toLocaleString()}
          </span>
          {item.failure && <span>{item.failure.message}</span>}
          {nav.run === item.id && (
            <>
              <span>执行 ID {item.execution_id ?? '—'}</span>
              {item.next_retry_at && (
                <span>预计重试 {new Date(item.next_retry_at).toLocaleString()}</span>
              )}
              {item.status === 'failed' && detail?.allowed_commands.includes('retry') && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    void submitCommand((envelope) => ({
                      ...envelope,
                      command: 'retry',
                      run_id: item.id,
                    }))
                  }
                >
                  重试
                </button>
              )}
            </>
          )}
          {item.session_id && (
            <button
              type="button"
              onClick={() => navigate({ tab: 'sessions', run: item.id, session: item.session_id })}
            >
              打开会话
            </button>
          )}
        </>
      )
    }
    if ('role' in item) {
      return (
        <>
          <button
            type="button"
            onClick={() =>
              navigate({ tab: 'sessions', session: item.session_id, run: item.current_run_id })
            }
          >
            {item.role === 'coordinator' ? '协调员会话' : '成员会话'}
          </button>
          <span>{item.session_id}</span>
        </>
      )
    }
    if ('media_type' in item) {
      return (
        <>
          <strong>{item.path}</strong>
          <span>
            {item.size_bytes.toLocaleString()} 字节 · {item.media_type}
          </span>
          <code>{item.checksum}</code>
          {(item.work_item_id ||
            (detail?.current_submission?.artifact_ids.includes(item.id) &&
              ['in_review', 'done'].includes(detail.task.status))) && (
            <button type="button" disabled={busy} onClick={() => void download(item.id, item.path)}>
              下载交付物
            </button>
          )}
        </>
      )
    }
    return (
      <>
        <strong>{item.kind}</strong>
        <span>
          {item.actor.kind} · {new Date(item.created_at).toLocaleString()}
        </span>
        <details>
          <summary>查看事件内容</summary>
          <pre>{JSON.stringify(item.payload, null, 2)}</pre>
        </details>
      </>
    )
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: Reconnects and task events invalidate the current page.
  useEffect(() => {
    const { tab } = nav
    if (tab === 'overview') return
    let current = true
    client[tab](taskId, {}).then(
      (value) => {
        if (current) setPage(value)
      },
      () => {
        if (current) setFault('无法加载该页签')
      },
    )
    return () => {
      current = false
    }
  }, [nav, taskId, client, revision])

  useEffect(() => {
    const sessionId = nav.session
    if (nav.tab !== 'sessions' || !sessionId) return
    const controller = new AbortController()
    const sessionError = '无法加载会话'
    let timer: ReturnType<typeof setTimeout> | undefined
    const load = async () => {
      try {
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)])
        const value = await readSession(taskId, sessionId, signal)
        if (controller.signal.aborted) return
        setSession(value)
        setFault((previous) => (previous === sessionError ? null : previous))
      } catch {
        if (!controller.signal.aborted) setFault(sessionError)
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(load, 3_000)
      }
    }
    void load()
    return () => {
      controller.abort()
      clearTimeout(timer)
      setSession(null)
    }
  }, [nav.tab, nav.session, taskId, readSession])

  async function download(id: string, path: string) {
    if (busy) return
    setBusy(true)
    setFault(null)
    try {
      const response = await fetch(
        `/api/teamwork/${encodeURIComponent(taskId)}/artifacts/${encodeURIComponent(id)}/download`,
        { headers: { 'X-Teamwork-Protocol': '1' }, credentials: 'same-origin' },
      )
      if (!response.ok)
        throw new Error(response.status === 404 ? '该文件未封存或提交已变更' : '暂时无法下载交付物')
      const url = URL.createObjectURL(await response.blob())
      const link = document.createElement('a')
      link.href = url
      link.download = path.split('/').pop() || 'artifact'
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch (error) {
      setFault(error instanceof Error ? error.message : '下载失败')
    } finally {
      setBusy(false)
    }
  }

  async function submitCommand(
    make: (envelope: { request_id: string; expected_version: number }) => TaskCommand,
  ) {
    if (!detail || busy) return
    setFault(null)
    setBusy(true)
    try {
      await client.commands(
        taskId,
        make({ request_id: crypto.randomUUID(), expected_version: detail.task.version }),
      )
    } catch (error) {
      setFault(error instanceof Error ? error.message : '命令失败')
    } finally {
      setBusy(false)
      refresh()
    }
  }

  return (
    <section className="tw-detail">
      <header className="tw-head">
        <div>
          <button type="button" onClick={close}>
            返回看板
          </button>
          <h1>{detail?.task.title ?? '任务详情'}</h1>
        </div>
        <output>
          {stale ? '正在恢复连接' : capabilities?.workerReady === false ? '执行服务未就绪' : ''}
        </output>
      </header>
      <nav className="tw-tabs" aria-label="任务详情">
        {(Object.keys(tabs) as Tab[]).map((tab) => (
          <button
            type="button"
            key={tab}
            aria-current={tab === nav.tab ? 'page' : undefined}
            onClick={() => navigate({ tab, run: null, session: null })}
          >
            {tabs[tab]}
          </button>
        ))}
      </nav>
      {fault && (
        <p className="tw-error" role="alert">
          {fault}
        </p>
      )}
      {nav.tab === 'overview' && detail && (
        <div className="tw-overview">
          <p>{detail.task.brief}</p>
          {detail.allowed_commands.includes('update_draft') && (
            <details className="tw-create" key={detail.task.version}>
              <summary>编辑草稿</summary>
              <form
                onSubmit={(e) => {
                  e.preventDefault()
                  const draft = readDraft(e.currentTarget)
                  if (!draft) return setFault('请填写标题、协调员和验收条件')
                  void submitCommand((envelope) => ({
                    ...envelope,
                    command: 'update_draft',
                    draft,
                  }))
                }}
              >
                <TaskFields task={detail.task} />
                <button type="submit" disabled={busy}>
                  保存草稿
                </button>
              </form>
            </details>
          )}
          {['ready', 'in_progress', 'blocked'].includes(detail.task.status) &&
            ['none', 'pause'].includes(detail.task.control_intent) && (
              <form
                className="tw-note"
                onSubmit={(e) => {
                  e.preventDefault()
                  void addInput()
                }}
              >
                <label>
                  补充要求
                  <textarea
                    required
                    disabled={busy}
                    value={note}
                    onChange={(e) => {
                      setNote(e.target.value)
                      setSubmittedNote(false)
                    }}
                  />
                </label>
                <button type="submit" disabled={busy || !note.trim()}>
                  发送给协调员
                </button>
                {submittedNote && <output>已保存，协调员将在后续执行时读取</output>}
              </form>
            )}
          <h2>验收条件</h2>
          <ul>
            {detail.task.acceptance.map((criterion, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: Criteria are fixed text without IDs and may repeat.
              <li key={index}>{criterion}</li>
            ))}
          </ul>
          {detail.task.blocked_reason && <p>{detail.task.blocked_reason.message}</p>}
          <div className="tw-card-actions">
            {(['start', 'pause', 'resume', 'cancel'] as const)
              .filter((action) => detail.allowed_commands.includes(action))
              .map((action) => (
                <button
                  type="button"
                  key={action}
                  disabled={busy}
                  onClick={() => {
                    if (action !== 'cancel' || window.confirm('取消这个任务？'))
                      void submitCommand((envelope) => ({ ...envelope, command: action }))
                  }}
                >
                  {{ start: '开始', pause: '暂停', resume: '恢复', cancel: '取消' }[action]}
                </button>
              ))}
          </div>
          {detail.current_submission && (
            <article className="tw-card">
              <h2>当前提交</h2>
              <p>{detail.current_submission.summary}</p>
              {detail.current_submission.criteria_evidence.map((item, index) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: The submitted evidence list is fixed and may repeat.
                <p key={index}>
                  {item.criterion} · {item.evidence}
                </p>
              ))}
              {detail.allowed_commands.includes('accept') && detail.task.result_run_id && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    const run = detail.task.result_run_id
                    const digest = detail.current_submission?.digest
                    if (run && digest)
                      void submitCommand((envelope) => ({
                        ...envelope,
                        command: 'accept',
                        result_run_id: run,
                        submission_digest: digest,
                      }))
                  }}
                >
                  验收通过
                </button>
              )}
              {detail.allowed_commands.includes('rework') && (
                <form
                  onSubmit={(event) => {
                    event.preventDefault()
                    const reason = String(
                      new FormData(event.currentTarget).get('reason') ?? '',
                    ).trim()
                    if (reason)
                      void submitCommand((envelope) => ({ ...envelope, command: 'rework', reason }))
                  }}
                >
                  <input name="reason" aria-label="返工原因" required />
                  <button type="submit" disabled={busy}>
                    退回返工
                  </button>
                </form>
              )}
            </article>
          )}
        </div>
      )}
      {nav.tab !== 'overview' && (
        <div className="tw-detail-list">
          {page?.items.map((item) => (
            <article key={'id' in item ? item.id : item.session_id} className="tw-card">
              {renderRow(item)}
            </article>
          ))}
          {page && !page.items.length && <p>暂无记录</p>}
          {page?.next_cursor && (
            <button
              type="button"
              disabled={busy}
              onClick={async () => {
                if (nav.tab === 'overview' || !page.next_cursor) return
                setBusy(true)
                try {
                  const next = await client[nav.tab](taskId, { cursor: page.next_cursor })
                  setPage((previous) =>
                    previous === page
                      ? { ...next, items: [...page.items, ...next.items] }
                      : previous,
                  )
                } catch {
                  setFault('无法加载更多')
                } finally {
                  setBusy(false)
                }
              }}
            >
              加载更多
            </button>
          )}
        </div>
      )}
      {nav.tab === 'sessions' && session && nav.session === session.session_id && detail && (
        <SessionView
          key={session.session_id}
          workspace_id={session.workspace_id}
          session_id={session.session_id}
          read_only
          messages={session.messages}
          question={session.question}
          onRespond={async (questionId, answers) => {
            if (!session.run_id) throw new Error('没有待答的执行')
            await client.respond(taskId, questionId, {
              answers,
              request_id: crypto.randomUUID(),
              expected_version: detail.task.version,
              session_id: session.session_id,
              run_id: session.run_id,
            })
            refresh()
          }}
        />
      )}
    </section>
  )
}
