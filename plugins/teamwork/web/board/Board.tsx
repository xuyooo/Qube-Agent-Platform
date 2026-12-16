import { type FormEvent, useMemo, useState } from 'react'
import {
  PluginSettingsSchema,
  type Priority,
  PrioritySchema,
  type TaskCommand,
  type TaskStatus,
  TaskStatusSchema,
  type TaskSummary,
  type TeamworkClient,
} from '../../contracts/index.js'
import { TeamworkApiError, teamworkRequest } from '../api.js'
import { useCapabilities } from '../capabilities.js'
import { useBoard } from '../query.js'
import { TaskFields, readDraft } from './TaskFields.js'

export const statusTitles: Record<TaskStatus, string> = {
  backlog: '待规划',
  ready: '待执行',
  in_progress: '进行中',
  blocked: '阻塞',
  in_review: '待验收',
  done: '已完成',
  cancelled: '已取消',
}
export const priorityTitles: Record<Priority, string> = {
  low: '低',
  normal: '常规',
  high: '高',
  urgent: '紧急',
}
const moveCommand = { ready: 'start', done: 'accept', cancelled: 'cancel' } as const

export function TeamworkBoard({
  client,
  openTask,
}: { client: TeamworkClient; openTask(id: string): void }) {
  const [search, setSearch] = useState('')
  const [coordinator, setCoordinator] = useState('')
  const [member, setMember] = useState('')
  const [priority, setPriority] = useState<Priority | ''>('')
  const [busy, setBusy] = useState<string | null>(null)
  const [fault, setFault] = useState<string | null>(null)
  const filters = useMemo(
    () => ({
      q: search.trim() || undefined,
      coordinator_id: coordinator.trim() || undefined,
      member_id: member.trim() || undefined,
      priority: priority || undefined,
    }),
    [search, coordinator, member, priority],
  )
  const data = useBoard(client, filters)
  const [revision, setRevision] = useState(0)
  const capabilities = useCapabilities(client, revision)
  const inactive = capabilities && capabilities.lifecycle !== 'active'
  async function enable(expected_version: number) {
    setBusy('enable')
    setFault(null)
    try {
      await teamworkRequest('/plugin/commands', PluginSettingsSchema.strip(), {
        command: 'enable',
        request_id: crypto.randomUUID(),
        expected_version,
      })
      data.refresh()
    } catch (error) {
      setFault(error instanceof Error ? error.message : '启用失败')
    } finally {
      setRevision((v) => v + 1)
      setBusy(null)
    }
  }

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const draft = readDraft(event.currentTarget)
    if (!draft) {
      setFault('请填写标题、协调员和验收条件')
      return
    }
    try {
      setBusy('create')
      setFault(null)
      const created = await client.create({
        request_id: crypto.randomUUID(),
        ...draft,
      })
      data.refresh()
      openTask(created.task.id)
    } catch (error) {
      setFault(error instanceof Error ? error.message : '创建失败')
    } finally {
      setBusy(null)
    }
  }

  async function command(
    item: TaskSummary,
    action: 'start' | 'accept' | 'cancel' | 'set_priority',
    value?: Priority,
  ) {
    if (busy || !item.allowed_commands.includes(action)) return
    if (action === 'cancel' && !window.confirm('取消这个任务？')) return
    const previous = data.board
    const { id, version, status } = item.task
    let optimistic: typeof previous = null
    const envelope = { request_id: crypto.randomUUID(), expected_version: version }
    setBusy(id)
    setFault(null)
    try {
      let input: TaskCommand
      if (action === 'set_priority' && value)
        input = { ...envelope, command: action, priority: value }
      else if (action === 'accept') {
        const detail = await client.get(id)
        if (!detail.current_submission) throw new Error('找不到当前提交')
        input = {
          ...envelope,
          command: action,
          result_run_id: detail.current_submission.run_id,
          submission_digest: detail.current_submission.digest,
        }
      } else if (action === 'start' || action === 'cancel') input = { ...envelope, command: action }
      else return
      const target = action === 'start' ? 'ready' : action === 'accept' ? 'done' : null
      if (target && target !== status && previous) {
        const columns = { ...previous.columns }
        const source = columns[status]
        const destination = columns[target]
        columns[status] = {
          ...source,
          items: source.items.filter((card) => card.task.id !== id),
          total: Math.max(0, source.total - 1),
        }
        columns[target] = {
          ...destination,
          items: [
            { ...item, task: { ...item.task, status: target }, allowed_commands: [] },
            ...destination.items,
          ],
          total: destination.total + 1,
        }
        optimistic = { ...previous, columns }
        data.setBoard(optimistic)
      }
      await client.commands(id, input)
    } catch (error) {
      if (optimistic) data.setBoard((current) => (current === optimistic ? previous : current))
      setFault(
        error instanceof TeamworkApiError && error.status === 409
          ? '任务已更新，正在刷新看板'
          : error instanceof Error
            ? error.message
            : '命令失败',
      )
    } finally {
      setBusy(null)
      data.refresh()
    }
  }

  return (
    <div className="tw-board-shell">
      <header className="tw-head">
        <div>
          <h1>协作看板</h1>
          <output>
            {data.connection === 'connected'
              ? '已连接'
              : data.connection === 'connecting'
                ? '连接中'
                : '连接中断'}
          </output>
        </div>
        {data.board && (
          <dl className="tw-metrics">
            <div>
              <dt>任务</dt>
              <dd>{data.board.metrics.tasks}</dd>
            </div>
            <div>
              <dt>执行中</dt>
              <dd>{data.board.metrics.running_runs}</dd>
            </div>
            <div>
              <dt>待回答</dt>
              <dd>{data.board.metrics.waiting_input}</dd>
            </div>
            <div>
              <dt>待验收</dt>
              <dd>{data.board.metrics.in_review}</dd>
            </div>
          </dl>
        )}
      </header>
      {inactive && (
        <div className="tw-card" aria-live="polite">
          <p>
            {capabilities.lifecycle === 'draining' ? '正在停止接收新任务' : 'Teamwork 已停用'}
            ，请联系管理员启用任务执行。
          </p>
          {capabilities.settings_version !== undefined && (
            <button
              type="button"
              disabled={!!busy}
              onClick={() => void enable(capabilities.settings_version!)}
            >
              启用任务执行
            </button>
          )}
        </div>
      )}
      <div className="tw-controls">
        <input
          aria-label="搜索任务"
          placeholder="搜索任务"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <input
          aria-label="按协调员筛选"
          placeholder="协调员 ID"
          value={coordinator}
          onChange={(e) => setCoordinator(e.target.value)}
        />
        <input
          aria-label="按成员筛选"
          placeholder="成员 ID"
          value={member}
          onChange={(e) => setMember(e.target.value)}
        />
        <select
          aria-label="按优先级筛选"
          value={priority}
          onChange={(e) => setPriority(e.target.value as Priority | '')}
        >
          <option value="">全部优先级</option>
          {PrioritySchema.options.map((p) => (
            <option key={p} value={p}>
              {priorityTitles[p]}
            </option>
          ))}
        </select>
        <button
          type="button"
          onClick={() => {
            data.refresh()
            setRevision((v) => v + 1)
          }}
        >
          刷新
        </button>
        <details className="tw-create">
          <summary>新建任务</summary>
          <form onSubmit={create}>
            <TaskFields />
            <button type="submit" disabled={busy !== null}>
              创建
            </button>
          </form>
        </details>
      </div>
      {(fault || data.error) && (
        <p className="tw-error" role="alert">
          {fault || data.error}
        </p>
      )}
      <div className="tw-columns" aria-busy={data.refreshing}>
        {TaskStatusSchema.options.map((status) => {
          const column = data.board?.columns[status]
          const action = moveCommand[status as keyof typeof moveCommand]
          return (
            <section
              key={status}
              className="tw-column"
              data-status={status}
              onDragOver={(event) => {
                if (action) {
                  event.preventDefault()
                  event.dataTransfer.dropEffect = 'move'
                }
              }}
              onDrop={(event) => {
                if (!action || !data.board) return
                event.preventDefault()
                const id = event.dataTransfer.getData('text/plain')
                const item = Object.values(data.board.columns)
                  .flatMap((page) => page.items)
                  .find((card) => card.task.id === id)
                if (item && item.task.status !== status) void command(item, action)
              }}
            >
              <h2>
                {statusTitles[status]} <span>{column?.total ?? '·'}</span>
              </h2>
              {column?.items.map((item) => (
                <article
                  className="tw-card"
                  key={item.task.id}
                  draggable={busy === null}
                  onDragStart={(event) => event.dataTransfer.setData('text/plain', item.task.id)}
                >
                  <button
                    type="button"
                    className="tw-card-title"
                    onClick={() => openTask(item.task.id)}
                  >
                    {item.task.title}
                  </button>
                  <p>协调员 {item.task.coordinator_id}</p>
                  {item.task.blocked_reason && <p>{item.task.blocked_reason.message}</p>}
                  {item.progress.latest_progress && <p>{item.progress.latest_progress}</p>}
                  {item.progress.planning_frozen && (
                    <p>
                      {item.progress.required_accepted}/{item.progress.required_total} 已验收
                    </p>
                  )}
                  <div className="tw-card-actions">
                    {item.allowed_commands.includes('set_priority') ? (
                      <select
                        aria-label={`${item.task.title} 优先级`}
                        value={item.task.priority}
                        disabled={busy !== null}
                        onChange={(e) =>
                          void command(item, 'set_priority', PrioritySchema.parse(e.target.value))
                        }
                      >
                        {PrioritySchema.options.map((p) => (
                          <option key={p} value={p}>
                            {priorityTitles[p]}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <span>{priorityTitles[item.task.priority]}</span>
                    )}
                    {item.allowed_commands.includes('start') && (
                      <button
                        type="button"
                        disabled={busy !== null}
                        onClick={() => void command(item, 'start')}
                      >
                        开始
                      </button>
                    )}
                    {item.allowed_commands.includes('accept') && (
                      <button
                        type="button"
                        disabled={busy !== null}
                        onClick={() => void command(item, 'accept')}
                      >
                        验收
                      </button>
                    )}
                    {item.allowed_commands.includes('cancel') && (
                      <button
                        type="button"
                        disabled={busy !== null}
                        onClick={() => void command(item, 'cancel')}
                      >
                        取消
                      </button>
                    )}
                  </div>
                </article>
              ))}
              {column?.next_cursor && (
                <button
                  type="button"
                  disabled={data.refreshing}
                  onClick={() => void data.loadMore(status)}
                >
                  加载更多
                </button>
              )}
            </section>
          )
        })}
      </div>
    </div>
  )
}
