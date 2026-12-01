import { useRef, useState } from 'react'
import type { TeamworkClient, WorkItem } from '../../../contracts/index.js'

const names: Record<WorkItem['status'], string> = {
  ready: '待执行',
  running: '执行中',
  submitted: '待协调员验收',
  blocked: '受阻',
  done: '已验收',
  cancelled: '已取消',
}

export function requestMemberRework(
  client: TeamworkClient,
  taskId: string,
  version: number,
  item: WorkItem,
  reason: string,
) {
  const runId =
    item.status === 'submitted'
      ? item.result_run_id
      : item.blocked_reason?.code === 'execution_failed'
        ? item.blocked_reason.run_id
        : null
  if (!runId || !reason.trim()) throw new Error('当前工作项缺少可返工的执行或反馈。')
  return client.inputs(taskId, {
    request_id: crypto.randomUUID(),
    expected_version: version,
    text: `请评估成员返工请求。仅当工作项及结果仍匹配时，使用 rework_item。${JSON.stringify({
      work_item_id: item.id,
      result_run_id: runId,
      reason: reason.trim(),
    })}`,
  })
}

interface Props {
  item: WorkItem
  items: readonly WorkItem[]
  canRequestRework: boolean
  requestRework(reason: string): Promise<unknown>
  showRun(runId: string): void
}

export function WorkItemDetail({ item, items, canRequestRework, requestRework, showRun }: Props) {
  const [reason, setReason] = useState('')
  const [status, setStatus] = useState<'idle' | 'busy' | 'sent' | 'failed'>('idle')
  const inFlight = useRef(false)
  const resultId = item.result_run_id ?? item.blocked_reason?.run_id ?? null
  const actionable =
    canRequestRework &&
    resultId &&
    (item.status === 'submitted' || item.blocked_reason?.code === 'execution_failed')
  const byId = new Map(items.map((other) => [other.id, other]))

  return (
    <section className="tw-member-item">
      <header className="tw-member-header">
        <div>
          <h3>{item.title}</h3>
          <p className="tw-member-assignee">
            工作区 <code>{item.assignee_id}</code>
          </p>
        </div>
        <span className="tw-member-status" data-status={item.status}>
          {names[item.status]}
        </span>
      </header>
      <div className="tw-member-body">
        <div>
          <h4>{item.required ? '必需工作项 · 验收条件' : '验收条件'}</h4>
          <ul>
            {item.criteria.map((criterion, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: Criteria are fixed text without IDs and may repeat.
              <li key={index}>{criterion}</li>
            ))}
          </ul>
        </div>
        {item.dependency_ids.length > 0 && (
          <div>
            <h4>前置工作项</h4>
            <ul>
              {item.dependency_ids.map((id) => {
                const dependency = byId.get(id)
                return (
                  <li key={id}>
                    {dependency?.title ?? id}
                    {dependency && <small>{names[dependency.status]}</small>}
                  </li>
                )
              })}
            </ul>
          </div>
        )}
      </div>
      {item.blocked_reason && <p className="tw-member-blocked">{item.blocked_reason.message}</p>}
      {item.rework_reason && <p className="tw-member-blocked">返工反馈 · {item.rework_reason}</p>}
      {item.submission && (
        <details className="tw-member-result">
          <summary>查看成员提交</summary>
          <p>{item.submission.summary}</p>
          <dl>
            {item.submission.criteria_evidence.map(({ criterion, evidence }, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: The submitted evidence list is fixed and may repeat.
              <div key={index}>
                <dt>{criterion}</dt>
                <dd>{evidence}</dd>
              </div>
            ))}
          </dl>
          <small>交付物 {item.submission.artifact_ids.length} 项</small>
        </details>
      )}
      {resultId && (
        <div className="tw-member-footer">
          <button type="button" onClick={() => showRun(resultId)}>
            打开执行记录
          </button>
          {actionable && status !== 'sent' && (
            <details>
              <summary>请求返工</summary>
              <form
                onSubmit={async (event) => {
                  event.preventDefault()
                  if (!reason.trim() || inFlight.current) return
                  inFlight.current = true
                  setStatus('busy')
                  try {
                    await requestRework(reason)
                    setStatus('sent')
                    setReason('')
                  } catch {
                    setStatus('failed')
                  } finally {
                    inFlight.current = false
                  }
                }}
              >
                <label>
                  返工原因
                  <textarea
                    value={reason}
                    onChange={(event) => setReason(event.currentTarget.value)}
                    required
                  />
                </label>
                <button type="submit" disabled={status === 'busy' || !reason.trim()}>
                  发送给协调员
                </button>
                {status === 'failed' && <p role="alert">反馈未发送。确认工作项状态后重试。</p>}
              </form>
            </details>
          )}
          {status === 'sent' && <output>反馈已发送给协调员。</output>}
        </div>
      )}
    </section>
  )
}
